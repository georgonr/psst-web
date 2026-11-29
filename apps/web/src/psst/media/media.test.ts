/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";
import {
    ROUND_VIDEO_MARKER,
    centerSquare,
    isRoundVideo,
    pickRecorderMimeType,
    roundVideoExtras,
    roundVideoFileName,
} from "./roundVideo";
import {
    OggParseError,
    TrimRange,
    buildOggPage,
    oggCrc,
    opusPacketSamples,
    parseOggPages,
    readOpusStream,
    trimOggOpus,
    writeOpusStream,
} from "./oggOpusTrim";

describe("PSST (R-2612, L2-06) round video", () => {
    it("recognises the iOS round video and MSC4546 circles, nothing else", () => {
        // m.video content as iOS psst lab sends it (encrypted file / thumbnail shortened)
        const ios = {
            msgtype: "m.video",
            body: "psst-round-video-20261128-101500.mp4",
            info: { mimetype: "video/mp4", w: 384, h: 384, duration: 4200, size: 520000, circle: true },
            file: { url: "mxc://psst.pro/abc" },
            [ROUND_VIDEO_MARKER]: true,
        };
        expect(isRoundVideo(ios)).toBe(true);
        expect(isRoundVideo({ msgtype: "m.video", info: { circle: true } })).toBe(true);
        expect(isRoundVideo({ msgtype: "m.video", info: { "org.matrix.msc4546.circle": true } })).toBe(true);
        expect(isRoundVideo({ msgtype: "m.video", [ROUND_VIDEO_MARKER]: true })).toBe(true);
        expect(isRoundVideo({ msgtype: "m.video", info: { circle: "yes" } })).toBe(false);
        expect(isRoundVideo({ msgtype: "m.video", info: { w: 384, h: 384 } })).toBe(false);
        expect(isRoundVideo(null)).toBe(false);
        expect(isRoundVideo("garbage")).toBe(false);
    });

    it("sends the same markers as iOS", () => {
        expect(roundVideoExtras()).toEqual({ content: { "eu.macet.psst.round_video": true }, info: { circle: true } });
        expect(roundVideoFileName(new Date(2026, 10, 28, 10, 15, 0))).toBe("psst-round-video-20261128-101500.mp4");
    });

    it("records only MP4 (iOS can't play WebM)", () => {
        expect(pickRecorderMimeType((t) => t.startsWith("video/webm"))).toBeNull();
        expect(pickRecorderMimeType((t) => t === "video/mp4;codecs=avc1,mp4a.40.2")).toBe(
            "video/mp4;codecs=avc1,mp4a.40.2",
        );
        expect(centerSquare(640, 480)).toEqual([80, 0, 480]);
        expect(centerSquare(480, 640)).toEqual([0, 80, 480]);
    });
});

function opusHead(preSkip = 312): Uint8Array {
    const head = new Uint8Array(19);
    head.set(new TextEncoder().encode("OpusHead"), 0);
    head[8] = 1; // version
    head[9] = 1; // mono
    head[10] = preSkip & 0xff;
    head[11] = preSkip >> 8;
    new DataView(head.buffer).setUint32(12, 48000, true);
    return head;
}

function opusTags(): Uint8Array {
    const vendor = new TextEncoder().encode("test");
    const tags = new Uint8Array(8 + 4 + vendor.length + 4);
    tags.set(new TextEncoder().encode("OpusTags"), 0);
    new DataView(tags.buffer).setUint32(8, vendor.length, true);
    tags.set(vendor, 12);
    return tags;
}

/** 20 ms CELT fullband packets (TOC 0xF8), `count` of them, each tagged with its index. */
function packets(count: number, size = 60): Uint8Array[] {
    return Array.from({ length: count }, (_, i) => {
        const p = new Uint8Array(size);
        p[0] = 0xf8;
        p[1] = i & 0xff;
        return p;
    });
}

function recording(count: number, size = 60): Uint8Array {
    return writeOpusStream({
        serial: 1234,
        preSkip: 312,
        head: opusHead(),
        tags: opusTags(),
        audio: packets(count, size),
    });
}

describe("PSST (R-2612, L2-07) voice message trimming", () => {
    it("trim range keeps at least one second", () => {
        const r = new TrimRange(10);
        expect(r.isFullRange).toBe(true);
        r.setStart(9.8);
        expect(r.start).toBe(9);
        r.setEnd(0);
        expect(r.end).toBe(10);
        const short = new TrimRange(0.6);
        expect(short.canTrim).toBe(false);
        expect(short.length).toBeCloseTo(0.6);
        const half = new TrimRange(10, 2.5, 7.5);
        expect(half.slice(Array.from({ length: 10 }, (_, i) => i))).toEqual([2, 3, 4, 5, 6, 7]);
    });

    it("Opus packet durations from the TOC byte", () => {
        expect(opusPacketSamples(new Uint8Array([0xf8]))).toBe(960); // CELT 20 ms
        expect(opusPacketSamples(new Uint8Array([0x18]))).toBe(2880); // SILK NB 60 ms (config 3)
        expect(opusPacketSamples(new Uint8Array([0x0b]))).toBe(0); // code 3 without a frame count byte
        expect(opusPacketSamples(new Uint8Array([0xf9]))).toBe(1920); // two 20 ms frames
        expect(opusPacketSamples(new Uint8Array([0xfb, 0x03]))).toBe(2880); // code 3, three frames
    });

    it("writes valid Ogg pages (capture pattern, CRC, granules, BOS/EOS)", () => {
        const data = recording(120);
        const pages = parseOggPages(data);
        expect(pages[0].headerType & 0x02).toBe(0x02);
        expect(pages[pages.length - 1].headerType & 0x04).toBe(0x04);
        expect(pages[pages.length - 1].granule).toBe(BigInt(312 + 120 * 960));
        pages.forEach((p, i) => expect(p.sequence).toBe(i));
        // Every page's CRC verifies.
        let offset = 0;
        for (const page of pages) {
            const length = 27 + page.segments.length + page.body.length;
            const bytes = data.slice(offset, offset + length);
            const stored = new DataView(bytes.buffer).getUint32(22, true);
            new DataView(bytes.buffer).setUint32(22, 0, true);
            expect(oggCrc(bytes)).toBe(stored);
            offset += length;
        }
        expect(buildOggPage(pages[0]).length).toBe(27 + pages[0].segments.length + pages[0].body.length);
    });

    it("keeps exactly the selected 20 ms packets and rewrites the stream", () => {
        const data = recording(150); // 3.0 s of packets, 2.9935 s playable
        const { data: cut, duration } = trimOggOpus(data, 1.0, 2.0);
        const stream = readOpusStream(cut);
        expect(stream.preSkip).toBe(312);
        // packets whose playable span overlaps [1.0, 2.0)
        const kept = stream.audio.map((p) => p[1]);
        expect(kept[0]).toBe(50);
        expect(kept[kept.length - 1]).toBe(100);
        expect(duration).toBeCloseTo((kept.length * 960 - 312) / 48000, 5);
        const pages = parseOggPages(cut);
        expect(pages[pages.length - 1].granule).toBe(BigInt(312 + kept.length * 960));
    });

    it("handles packets larger than 255 bytes (lacing) and many per page", () => {
        const data = recording(80, 600);
        const { data: cut } = trimOggOpus(data, 0, 10);
        expect(readOpusStream(cut).audio.map((p) => p.length)).toEqual(Array(80).fill(600));
    });

    it("refuses what isn't Ogg Opus or an empty selection", () => {
        expect(() => trimOggOpus(new Uint8Array([1, 2, 3]), 0, 1)).toThrow(OggParseError);
        expect(() => trimOggOpus(recording(10), 5, 6)).toThrow(OggParseError);
    });
});
