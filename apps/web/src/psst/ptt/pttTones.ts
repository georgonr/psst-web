/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, F): the walkie-talkie tones, as short WebAudio beeps (no audio files): start (two rising beeps), end
 * (one low beep) and busy (three short low beeps). Played locally only — never into the call.
 */

import { logger } from "matrix-js-sdk/src/logger";

export type PttTone = "start" | "end" | "busy";

/** [frequency Hz, start offset s, duration s] */
export const PTT_TONE_STEPS: Record<PttTone, Array<[number, number, number]>> = {
    start: [
        [880, 0, 0.06],
        [1320, 0.08, 0.06],
    ],
    end: [[660, 0, 0.12]],
    busy: [
        [420, 0, 0.08],
        [420, 0.14, 0.08],
        [420, 0.28, 0.08],
    ],
};

let context: AudioContext | null = null;

function audioContext(): AudioContext | null {
    if (context) return context;
    const Ctor: typeof AudioContext | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    context = new Ctor();
    return context;
}

/** Creates / resumes the audio context; call it from a user gesture (joining) so later tones may play. */
export function primePttTones(): void {
    try {
        void audioContext()?.resume();
    } catch (e) {
        logger.debug("psst ptt: no audio context", e);
    }
}

export function playPttTone(tone: PttTone): void {
    try {
        const ctx = audioContext();
        if (!ctx) return;
        if (ctx.state === "suspended") void ctx.resume();
        const t0 = ctx.currentTime + 0.01;
        for (const [freq, offset, duration] of PTT_TONE_STEPS[tone]) {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "sine";
            osc.frequency.value = freq;
            const start = t0 + offset;
            const end = start + duration;
            gain.gain.setValueAtTime(0, start);
            gain.gain.linearRampToValueAtTime(0.18, start + 0.005);
            gain.gain.setValueAtTime(0.18, end - 0.01);
            gain.gain.linearRampToValueAtTime(0, end);
            osc.connect(gain).connect(ctx.destination);
            osc.start(start);
            osc.stop(end + 0.02);
        }
    } catch (e) {
        logger.debug("psst ptt: playing a tone failed", e);
    }
}
