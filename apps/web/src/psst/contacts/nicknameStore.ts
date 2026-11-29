/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-19): the custom contact names known in this tab / desktop window.
 *
 * Web and desktop keep the map ONLY IN MEMORY (never in localStorage / IndexedDB): it is re-read from the private
 * encrypted room after every start, so no name lies on the disk in the clear. A name edited while offline is kept
 * here until it reached the room (status "pending"); closing psst before that loses it.
 */

import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import { type NicknameMap, effectiveNames, mergeMaps, setNickname as setInMap } from "./nicknames";
import { foldedIncludes } from "../common/fold";

export type NicknameSyncStatus = "idle" | "syncing" | "synced" | "pending" | "waitingForKeys" | "failed";

export const NICKNAMES_CHANGED = "psst_nicknames_changed";

export class PsstNicknameStore extends TypedEventEmitter<
    typeof NICKNAMES_CHANGED,
    { [NICKNAMES_CHANGED]: () => void }
> {
    private static _instance: PsstNicknameStore | undefined;
    public static get instance(): PsstNicknameStore {
        if (!this._instance) this._instance = new PsstNicknameStore();
        return this._instance;
    }

    public constructor() {
        super();
        this.setMaxListeners(0); // every sender tile listens
    }

    private _map: NicknameMap = {};
    private _needsPublish = false;
    private _roomId: string | null = null;
    private _status: NicknameSyncStatus = "idle";
    private accountId: string | null = null;
    /** Partner of a 1:1 DM (set by the app glue: DMRoomMap + members). */
    public dmPartnerResolver: ((roomId: string) => string | null) | null = null;

    public get map(): NicknameMap {
        return this._map;
    }
    public get needsPublish(): boolean {
        return this._needsPublish;
    }
    public get roomId(): string | null {
        return this._roomId;
    }
    public get status(): NicknameSyncStatus {
        return this._status;
    }

    /** A new session: forget everything of the previous account. */
    public configure(accountId: string | null): void {
        if (accountId === this.accountId) return;
        this.accountId = accountId;
        this._map = {};
        this._needsPublish = false;
        this._roomId = null;
        this._status = "idle";
        this.changed();
    }

    public nickname(userId: string | undefined | null): string | null {
        if (!userId) return null;
        return this._map[userId]?.name ?? null;
    }

    public isPrivateStoreRoom(roomId: string | undefined | null): boolean {
        return !!roomId && roomId === this._roomId;
    }

    /** The custom name of the partner of a 1:1 DM, if any. */
    public dmName(roomId: string): string | null {
        if (Object.keys(this._map).length === 0) return null;
        const partner = this.dmPartnerResolver?.(roomId);
        return partner ? this.nickname(partner) : null;
    }

    /** User IDs whose custom name matches `query` (case + diacritics insensitive). */
    public usersMatching(query: string): string[] {
        return Object.entries(effectiveNames(this._map))
            .filter(([, name]) => foldedIncludes(name, query))
            .map(([userId]) => userId);
    }

    public setLocal(userId: string, name: string | null, now: number): void {
        this._map = setInMap(this._map, userId, name, now);
        this._needsPublish = true;
        this.changed();
    }

    public merge(remote: NicknameMap): void {
        const merged = mergeMaps(this._map, remote);
        const before = JSON.stringify(this._map);
        this._map = merged;
        if (JSON.stringify(merged) !== before) this.changed();
    }

    public setNeedsPublish(value: boolean): void {
        this._needsPublish = value;
    }

    public setRoomId(roomId: string | null): void {
        if (roomId === this._roomId) return;
        this._roomId = roomId;
        this.changed();
    }

    public setStatus(status: NicknameSyncStatus): void {
        if (status === this._status) return;
        this._status = status;
        this.emit(NICKNAMES_CHANGED);
    }

    private changed(): void {
        this.emit(NICKNAMES_CHANGED);
    }
}
