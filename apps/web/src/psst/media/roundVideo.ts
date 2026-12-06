/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-06): round video messages, like iOS PsstRoundVideo.
 *
 * A round video is a standard `m.video` (encrypted file + encrypted thumbnail, like any video) whose `info` carries
 * MSC4546 `circle: true` and whose content additionally carries `"eu.macet.psst.round_video": true`. Square
 * 384×384 H.264 + AAC in MP4, at most 60 s, shorter than 0.5 s is discarded. Clients that know neither show a
 * normal square video.
 */

export const ROUND_VIDEO_MARKER = "eu.macet.psst.round_video";
export const ROUND_VIDEO_MAX_MS = 60_000;
export const ROUND_VIDEO_MIN_MS = 500;
export const ROUND_VIDEO_SIDE = 384;
export const ROUND_VIDEO_VIDEO_BPS = 1_000_000;
export const ROUND_VIDEO_AUDIO_BPS = 64_000;

/** Whether an `m.video` content is a round video (psst marker or MSC4546, stable and unstable spelling). */
export function isRoundVideo(content: unknown): boolean {
    if (!content || typeof content !== "object") return false;
    const c = content as Record<string, unknown>;
    if (c[ROUND_VIDEO_MARKER] === true) return true;
    const info = c["info"];
    if (info && typeof info === "object") {
        const i = info as Record<string, unknown>;
        return i["circle"] === true || i["org.matrix.msc4546.circle"] === true;
    }
    return false;
}

/** Extra top-level content and info merged into the m.video event. */
export function roundVideoExtras(): { content: Record<string, unknown>; info: Record<string, unknown> } {
    return { content: { [ROUND_VIDEO_MARKER]: true }, info: { circle: true } };
}

/** File name = `body` of the m.video event ("psst-round-video-20261129-101500.mp4"). */
export function roundVideoFileName(date = new Date(), extension = "mp4"): string {
    const pad = (n: number): string => String(n).padStart(2, "0");
    const stamp =
        `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
        `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    return `psst-round-video-${stamp}.${extension}`;
}

/**
 * The MediaRecorder type to record with: only MP4 with H.264 (iOS / Android play it; WebM does not play on iOS).
 * Null when this browser can't record MP4 — then psst on this browser only displays round videos.
 */
export function pickRecorderMimeType(isTypeSupported: (type: string) => boolean): string | null {
    const candidates = [
        "video/mp4;codecs=avc1.4d401e,mp4a.40.2",
        "video/mp4;codecs=avc1.42e01e,mp4a.40.2",
        "video/mp4;codecs=avc1,mp4a.40.2",
        "video/mp4;codecs=avc1",
        "video/mp4",
    ];
    for (const type of candidates) {
        try {
            if (isTypeSupported(type)) return type;
        } catch {
            /* ignore */
        }
    }
    return null;
}

/** Centre square crop of a w×h source: [sx, sy, side]. */
export function centerSquare(width: number, height: number): [number, number, number] {
    const side = Math.min(width, height);
    return [Math.floor((width - side) / 2), Math.floor((height - side) / 2), side];
}

/**
 * PSST (R-2701): why this browser can't record round videos, or null when it can.
 * - `no_camera`: no `navigator.mediaDevices.getUserMedia` (old browser, or a page that isn't https);
 * - `no_recorder`: no `MediaRecorder`;
 * - `no_crop`: no `HTMLCanvasElement.captureStream` (needed for the square crop);
 * - `no_mp4`: MediaRecorder can't write MP4 / H.264 — Firefox records only WebM, which iOS can't play.
 */
export type RoundVideoRecordingBlocker = "no_camera" | "no_recorder" | "no_crop" | "no_mp4";

export interface RoundVideoRecordingEnvironment {
    hasGetUserMedia: boolean;
    hasMediaRecorder: boolean;
    hasCanvasCapture: boolean;
    isTypeSupported: (type: string) => boolean;
}

export type RoundVideoRecordingSupport =
    | { supported: true; mimeType: string }
    | { supported: false; blocker: RoundVideoRecordingBlocker };

/** PSST (R-2701): whether (and with which MP4 type) round videos can be recorded in this environment. */
export function roundVideoRecordingSupport(env: RoundVideoRecordingEnvironment): RoundVideoRecordingSupport {
    if (!env.hasGetUserMedia) return { supported: false, blocker: "no_camera" };
    if (!env.hasMediaRecorder) return { supported: false, blocker: "no_recorder" };
    if (!env.hasCanvasCapture) return { supported: false, blocker: "no_crop" };
    const mimeType = pickRecorderMimeType(env.isTypeSupported);
    return mimeType ? { supported: true, mimeType } : { supported: false, blocker: "no_mp4" };
}

/** PSST (R-2701): the environment of this browser / psst desktop. */
export function currentRecordingEnvironment(): RoundVideoRecordingEnvironment {
    const hasMediaRecorder = typeof MediaRecorder !== "undefined";
    return {
        hasGetUserMedia: typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function",
        hasMediaRecorder,
        hasCanvasCapture: typeof HTMLCanvasElement !== "undefined" && "captureStream" in HTMLCanvasElement.prototype,
        isTypeSupported: (type) => hasMediaRecorder && MediaRecorder.isTypeSupported(type),
    };
}

/**
 * PSST (R-2701): the playing length in seconds. Fragmented MP4 from MediaRecorder (Chrome) often reports an
 * infinite or missing duration, so the event's `info.duration` (ms) is the fallback.
 */
export function roundVideoDurationSeconds(elementDuration: number | undefined, infoDurationMs: unknown): number {
    if (elementDuration !== undefined && Number.isFinite(elementDuration) && elementDuration > 0)
        return elementDuration;
    if (typeof infoDurationMs === "number" && Number.isFinite(infoDurationMs) && infoDurationMs > 0)
        return infoDurationMs / 1000;
    return 0;
}

/** PSST (R-2701): played fraction 0…1 for the progress ring (0 while the length is unknown). */
export function roundVideoProgress(currentTime: number, durationSeconds: number): number {
    if (!(durationSeconds > 0) || !Number.isFinite(currentTime) || currentTime <= 0) return 0;
    return Math.min(1, currentTime / durationSeconds);
}

/** PSST (R-2701): `stroke-dashoffset` of a ring with the given circumference at a played fraction. */
export function ringDashOffset(progress: number, circumference: number): number {
    const p = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
    return circumference * (1 - p);
}

/** PSST (R-2701): "0:07" / "1:00" — the remaining time shown on the inline player. */
export function formatClock(seconds: number): string {
    const s = Math.max(0, Math.ceil(Number.isFinite(seconds) ? seconds : 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
