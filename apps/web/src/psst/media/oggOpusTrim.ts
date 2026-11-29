/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-07): trimming a recorded voice message before it is sent, without re-encoding.
 *
 * Element's recorder writes Ogg Opus (48 kHz, 20 ms frames). The trim keeps the OpusHead / OpusTags header packets
 * and the audio packets whose start lies inside the selection, then writes a fresh Ogg stream: new page sequence
 * numbers, granule positions (pre-skip + kept samples) and CRCs. Precision is one Opus packet (20 ms). The event
 * format of the voice message does not change (duration and waveform are computed from the trimmed part).
 */

export const TRIM_MIN_LENGTH_S = 1.0;
const OPUS_RATE = 48000;

/** Selected part of a recording in seconds; at least 1 s (or the whole recording if shorter) stays selected. */
export class TrimRange {
    public readonly duration: number;
    private _start = 0;
    private _end: number;

    public constructor(duration: number, start = 0, end?: number) {
        this.duration = Math.max(0, duration);
        this._end = this.duration;
        this.setStart(start);
        this.setEnd(end ?? this.duration);
    }

    public get start(): number {
        return this._start;
    }
    public get end(): number {
        return this._end;
    }
    public get length(): number {
        return this._end - this._start;
    }
    public get effectiveMinLength(): number {
        return Math.min(TRIM_MIN_LENGTH_S, this.duration);
    }
    public get isFullRange(): boolean {
        return this._start < 0.05 && this.duration - this._end < 0.05;
    }
    public get canTrim(): boolean {
        return this.duration > TRIM_MIN_LENGTH_S;
    }

    public setStart(value: number): void {
        this._start = Math.max(0, Math.min(Math.max(0, value), this._end - this.effectiveMinLength));
    }

    public setEnd(value: number): void {
        this._end = Math.min(
            this.duration,
            Math.max(Math.min(this.duration, value), this._start + this.effectiveMinLength),
        );
    }

    /** Waveform samples of the selected part (`samples` spread over the whole duration). */
    public slice(samples: number[]): number[] {
        if (samples.length === 0 || this.duration <= 0) return samples;
        const lower = Math.min(
            samples.length - 1,
            Math.max(0, Math.floor((this._start / this.duration) * samples.length)),
        );
        const upper = Math.min(
            samples.length,
            Math.max(lower + 1, Math.ceil((this._end / this.duration) * samples.length)),
        );
        return samples.slice(lower, upper);
    }
}

// ---------------------------------------------------------------------------------------------- Ogg

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let r = i << 24;
        for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
        table[i] = r >>> 0;
    }
    return table;
})();

export function oggCrc(data: Uint8Array): number {
    let crc = 0;
    for (let i = 0; i < data.length; i++) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ data[i]) & 0xff]) >>> 0;
    return crc >>> 0;
}

export interface OggPage {
    headerType: number;
    granule: bigint;
    serial: number;
    sequence: number;
    /** Lacing values. */
    segments: number[];
    body: Uint8Array;
}

export class OggParseError extends Error {}

export function parseOggPages(data: Uint8Array): OggPage[] {
    const pages: OggPage[] = [];
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let offset = 0;
    while (offset < data.length) {
        if (offset + 27 > data.length) throw new OggParseError("truncated page header");
        if (
            data[offset] !== 0x4f ||
            data[offset + 1] !== 0x67 ||
            data[offset + 2] !== 0x67 ||
            data[offset + 3] !== 0x53
        ) {
            throw new OggParseError("missing OggS capture pattern");
        }
        const headerType = data[offset + 5];
        const granule = view.getBigInt64(offset + 6, true);
        const serial = view.getUint32(offset + 14, true);
        const sequence = view.getUint32(offset + 18, true);
        const count = data[offset + 26];
        if (offset + 27 + count > data.length) throw new OggParseError("truncated segment table");
        const segments = Array.from(data.subarray(offset + 27, offset + 27 + count));
        const bodyLength = segments.reduce((a, b) => a + b, 0);
        const bodyStart = offset + 27 + count;
        if (bodyStart + bodyLength > data.length) throw new OggParseError("truncated page body");
        pages.push({
            headerType,
            granule,
            serial,
            sequence,
            segments,
            body: data.subarray(bodyStart, bodyStart + bodyLength),
        });
        offset = bodyStart + bodyLength;
    }
    return pages;
}

/** Joins the pages' lacing into packets. */
export function oggPackets(pages: OggPage[]): Uint8Array[] {
    const packets: Uint8Array[] = [];
    let pending: Uint8Array[] = [];
    for (const page of pages) {
        let position = 0;
        for (const lace of page.segments) {
            pending.push(page.body.subarray(position, position + lace));
            position += lace;
            if (lace < 255) {
                packets.push(concat(pending));
                pending = [];
            }
        }
    }
    if (pending.length) packets.push(concat(pending));
    return packets;
}

function concat(parts: Uint8Array[]): Uint8Array {
    const length = parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(length);
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }
    return out;
}

/** Samples (at 48 kHz) of one Opus packet, from its TOC byte (RFC 6716 §3.1). */
export function opusPacketSamples(packet: Uint8Array): number {
    if (packet.length === 0) return 0;
    const toc = packet[0];
    const config = toc >> 3;
    let frameSamples: number;
    if (config < 12) frameSamples = [480, 960, 1920, 2880][config & 3]; // SILK 10/20/40/60 ms
    else if (config < 16) frameSamples = [480, 960][config & 1]; // hybrid 10/20 ms
    else frameSamples = [120, 240, 480, 960][config & 3]; // CELT 2.5/5/10/20 ms
    const code = toc & 3;
    let frames: number;
    if (code === 0) frames = 1;
    else if (code === 1 || code === 2) frames = 2;
    else frames = packet.length > 1 ? packet[1] & 0x3f : 0;
    return frameSamples * frames;
}

export function buildOggPage(page: OggPage): Uint8Array {
    const out = new Uint8Array(27 + page.segments.length + page.body.length);
    const view = new DataView(out.buffer);
    out.set([0x4f, 0x67, 0x67, 0x53], 0);
    out[4] = 0;
    out[5] = page.headerType;
    view.setBigInt64(6, page.granule, true);
    view.setUint32(14, page.serial, true);
    view.setUint32(18, page.sequence, true);
    view.setUint32(22, 0, true);
    out[26] = page.segments.length;
    out.set(page.segments, 27);
    out.set(page.body, 27 + page.segments.length);
    view.setUint32(22, oggCrc(out), true);
    return out;
}

function lacing(length: number): number[] {
    const out: number[] = [];
    let remaining = length;
    while (remaining >= 255) {
        out.push(255);
        remaining -= 255;
    }
    out.push(remaining);
    return out;
}

export interface OpusStream {
    serial: number;
    preSkip: number;
    head: Uint8Array;
    tags: Uint8Array;
    audio: Uint8Array[];
}

export function readOpusStream(data: Uint8Array): OpusStream {
    const pages = parseOggPages(data);
    if (pages.length === 0) throw new OggParseError("no pages");
    const packets = oggPackets(pages);
    const head = packets[0];
    const magic = String.fromCharCode(...Array.from(head?.subarray(0, 8) ?? []));
    if (magic !== "OpusHead" || head.length < 19) throw new OggParseError("not an Ogg Opus stream");
    const preSkip = head[10] | (head[11] << 8);
    return { serial: pages[0].serial, preSkip, head, tags: packets[1] ?? new Uint8Array(), audio: packets.slice(2) };
}

/** Total duration (s) of an Ogg Opus stream, from its packets. */
export function opusDurationSeconds(stream: OpusStream): number {
    const samples = stream.audio.reduce((a, p) => a + opusPacketSamples(p), 0);
    return Math.max(0, samples - stream.preSkip) / OPUS_RATE;
}

export function writeOpusStream(stream: OpusStream, packetsPerPage = 50): Uint8Array {
    const pages: Uint8Array[] = [];
    let sequence = 0;
    pages.push(
        buildOggPage({
            headerType: 0x02,
            granule: 0n,
            serial: stream.serial,
            sequence: sequence++,
            segments: lacing(stream.head.length),
            body: stream.head,
        }),
    );
    pages.push(
        buildOggPage({
            headerType: 0,
            granule: 0n,
            serial: stream.serial,
            sequence: sequence++,
            segments: lacing(stream.tags.length),
            body: stream.tags,
        }),
    );
    let granule = stream.preSkip;
    for (let i = 0; i < stream.audio.length; i += packetsPerPage) {
        const group = stream.audio.slice(i, i + packetsPerPage);
        let segments: number[] = [];
        for (const p of group) segments = segments.concat(lacing(p.length));
        // A page holds at most 255 lacing values: start again with smaller pages when a group doesn't fit.
        if (segments.length > 255 && packetsPerPage > 1) {
            return writeOpusStream(stream, Math.max(1, Math.floor(packetsPerPage / 2)));
        }
        granule += group.reduce((a, p) => a + opusPacketSamples(p), 0);
        const last = i + packetsPerPage >= stream.audio.length;
        pages.push(
            buildOggPage({
                headerType: last ? 0x04 : 0,
                granule: BigInt(granule),
                serial: stream.serial,
                sequence: sequence++,
                segments,
                body: concat(group),
            }),
        );
    }
    return concat(pages);
}

/**
 * Keeps the audio packets whose start time lies in [start, end) seconds. Returns the new Ogg Opus bytes and the
 * new duration in seconds.
 */
export function trimOggOpus(data: Uint8Array, start: number, end: number): { data: Uint8Array; duration: number } {
    const stream = readOpusStream(data);
    const kept: Uint8Array[] = [];
    let position = -stream.preSkip; // samples of playable audio before this packet
    const startSamples = Math.round(start * OPUS_RATE);
    const endSamples = Math.round(end * OPUS_RATE);
    for (const packet of stream.audio) {
        const samples = opusPacketSamples(packet);
        // Packets inside the pre-skip belong to the first kept packet's warm-up.
        if (position + samples > startSamples && position < endSamples) kept.push(packet);
        position += samples;
    }
    if (kept.length === 0) throw new OggParseError("empty selection");
    const trimmed: OpusStream = { ...stream, audio: kept };
    return { data: writeOpusStream(trimmed), duration: opusDurationSeconds(trimmed) };
}
