/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, F): who holds the floor of a walkie-talkie, from the `eu.macet.psst.ptt_floor` events seen so far.
 *
 * - A take counts until the release with the same `seq` from the same user, until `PSST_PTT_MAX_TRANSMISSION_MS`
 *   (plus a little slack) has passed, or until the user no longer has an active MatrixRTC membership.
 * - When takes overlap, the earliest `origin_server_ts` wins; ties go to the smaller user ID. Normally there is only
 *   one live take, so the holder is "the latest take without a matching release".
 *
 * Pure logic (no SDK), so it is unit tested on its own.
 */

import { type PttFloorAction, PSST_PTT_MAX_TRANSMISSION_MS } from "./pttCodec";

/** Takes are kept a little longer than 60 s, for the auto release to arrive. */
export const PTT_TAKE_SLACK_MS = 5_000;

export interface PttFloorEvent {
    sender: string;
    action: PttFloorAction;
    seq: number;
    /** `origin_server_ts` (local time for our own take until its remote echo arrives). */
    ts: number;
}

export interface PttTake {
    userId: string;
    seq: number;
    ts: number;
}

/** Whether take `a` wins over take `b`: earlier `origin_server_ts`, ties to the smaller user ID. */
export function takeWins(a: PttTake, b: PttTake): boolean {
    if (a.ts !== b.ts) return a.ts < b.ts;
    return a.userId < b.userId;
}

export class PttFloorModel {
    /** The newest take of each user. */
    private readonly takes = new Map<string, PttTake>();
    /** The released seqs of each user (a release may arrive before its take). */
    private readonly released = new Map<string, Set<number>>();

    /** Applies a floor event; applying the same one again (e.g. its remote echo) updates its timestamp. */
    public apply(ev: PttFloorEvent): void {
        if (ev.action === "release") {
            let seqs = this.released.get(ev.sender);
            if (!seqs) {
                seqs = new Set();
                this.released.set(ev.sender, seqs);
            }
            seqs.add(ev.seq);
            if (seqs.size > 64) seqs.delete(seqs.values().next().value!);
            return;
        }
        const current = this.takes.get(ev.sender);
        if (!current || current.seq === ev.seq || ev.ts >= current.ts) {
            this.takes.set(ev.sender, { userId: ev.sender, seq: ev.seq, ts: ev.ts });
        }
    }

    /** The live takes: not released, not older than the maximum, from users with an active membership. */
    public liveTakes(now: number, isActive: (userId: string) => boolean): PttTake[] {
        const live: PttTake[] = [];
        for (const take of this.takes.values()) {
            if (this.released.get(take.userId)?.has(take.seq)) continue;
            if (now - take.ts > PSST_PTT_MAX_TRANSMISSION_MS + PTT_TAKE_SLACK_MS) continue;
            if (!isActive(take.userId)) continue;
            live.push(take);
        }
        return live;
    }

    /** Who holds the floor now, or null. */
    public holder(now: number, isActive: (userId: string) => boolean): PttTake | null {
        let best: PttTake | null = null;
        for (const take of this.liveTakes(now, isActive)) {
            if (!best || takeWins(take, best)) best = take;
        }
        return best;
    }

    public clear(): void {
        this.takes.clear();
        this.released.clear();
    }
}

/** What pressing the talk button does: transmit when nobody (else) holds the floor, otherwise "busy". */
export function pressOutcome(holder: PttTake | null, me: string): "transmit" | "busy" {
    return holder && holder.userId !== me ? "busy" : "transmit";
}

/** Space as the talk key only when the focus is not in something you type into. */
export function isTypingTarget(target: EventTarget | null): boolean {
    if (!target || typeof (target as HTMLElement).tagName !== "string") return false;
    const el = target as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === "textarea" || tag === "select") return true;
    if (tag === "input") {
        const type = ((el as HTMLInputElement).type || "text").toLowerCase();
        return !["button", "checkbox", "radio", "range", "submit", "reset", "image", "color", "file"].includes(type);
    }
    if (el.isContentEditable) return true;
    if (el.closest?.("[contenteditable]:not([contenteditable='false'])")) return true;
    const role = el.getAttribute?.("role");
    return role === "textbox" || role === "combobox" || role === "searchbox";
}
