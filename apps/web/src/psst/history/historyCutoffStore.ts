/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-18): the cutoffs known on this device, per room, kept in localStorage (only a timestamp and an
 * event ID per room — never content) so that cleared messages stay hidden after a reload and offline. A cutoff only
 * moves forward.
 */

import { type MatrixEvent, TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import { type HistoryClearedMarker, markerHides, mergeMarker } from "./historyMarker";
import { readJSON, writeJSON } from "../common/matrixRaw";

export const HISTORY_CUTOFF_ADVANCED = "psst_history_cutoff_advanced";

export class PsstHistoryCutoffStore extends TypedEventEmitter<
    typeof HISTORY_CUTOFF_ADVANCED,
    { [HISTORY_CUTOFF_ADVANCED]: (roomId: string, marker: HistoryClearedMarker) => void }
> {
    private static _instance: PsstHistoryCutoffStore | undefined;
    public static get instance(): PsstHistoryCutoffStore {
        if (!this._instance) this._instance = new PsstHistoryCutoffStore();
        return this._instance;
    }

    public constructor() {
        super();
        this.setMaxListeners(0);
    }

    private cutoffs: Record<string, HistoryClearedMarker> = {};
    private storageKey: string | null = null;

    /** Loads the cutoffs of an account (null = in memory only). */
    public configure(accountId: string | null): void {
        this.storageKey = accountId ? `psst_history_cutoffs:${accountId}` : null;
        this.cutoffs = (this.storageKey && readJSON<Record<string, HistoryClearedMarker>>(this.storageKey)) || {};
    }

    public marker(roomId: string | undefined | null): HistoryClearedMarker | null {
        return roomId ? (this.cutoffs[roomId] ?? null) : null;
    }

    public get all(): Record<string, HistoryClearedMarker> {
        return { ...this.cutoffs };
    }

    /** Applies a marker; returns true when the room's cutoff advanced. */
    public apply(roomId: string, marker: HistoryClearedMarker): boolean {
        const old = this.cutoffs[roomId];
        const merged = mergeMarker(marker, old);
        if (old && merged.clearedBeforeTs <= old.clearedBeforeTs) return false;
        this.cutoffs[roomId] = merged;
        if (this.storageKey) writeJSON(this.storageKey, this.cutoffs);
        this.emit(HISTORY_CUTOFF_ADVANCED, roomId, merged);
        return true;
    }

    /** Whether the event lies at or before its room's cutoff. */
    public hides(event: MatrixEvent): boolean {
        const marker = this.marker(event.getRoomId());
        if (!marker) return false;
        // Local echoes (not sent yet) are always newer than the cutoff.
        const id = event.getId();
        if (!id || id.startsWith("~")) return false;
        return markerHides(marker, event.getTs(), id);
    }

    /** Drops the listeners (tests, sign out). */
    public destroy(): void {
        this.removeAllListeners();
    }

    public reset(): void {
        this.cutoffs = {};
        if (this.storageKey) writeJSON(this.storageKey, null);
    }
}

/** For shouldHideEvent and the room list preview. */
export function psstHiddenByHistoryCutoff(event: MatrixEvent): boolean {
    return PsstHistoryCutoffStore.instance.hides(event);
}
