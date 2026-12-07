/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A1): navigation to the Walkie-talkie screen in the main area — `#/walkie` (the list) and
 * `#/walkie/<room id>` (one walkie-talkie). MatrixChat shows the page; this store says which walkie-talkie is open
 * and whether the screen is shown (the space panel item is highlighted then).
 */

import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import defaultDispatcher from "../../dispatcher/dispatcher";

export const PSST_WALKIE_SCREEN = "walkie";
export const PSST_VIEW_WALKIE = "psst_view_walkie";
export const WALKIE_NAV_UPDATE = "psst_walkie_nav_update";

export class PsstWalkieNav extends TypedEventEmitter<typeof WALKIE_NAV_UPDATE, { [WALKIE_NAV_UPDATE]: () => void }> {
    private static _instance: PsstWalkieNav | null = null;
    public static get instance(): PsstWalkieNav {
        this._instance ??= new PsstWalkieNav();
        return this._instance;
    }

    private _active = false;
    private _roomId: string | null = null;

    /** The Walkie-talkie screen is shown. */
    public get active(): boolean {
        return this._active;
    }

    /** The open walkie-talkie (its parent room), or null for the list. */
    public get roomId(): string | null {
        return this._roomId;
    }

    public setActive(active: boolean): void {
        if (active === this._active) return;
        this._active = active;
        this.emit(WALKIE_NAV_UPDATE);
    }

    public select(roomId: string | null): void {
        if (roomId === this._roomId) return;
        this._roomId = roomId;
        this.emit(WALKIE_NAV_UPDATE);
    }
}

/** Opens the Walkie-talkie screen: the list, or the screen of one walkie-talkie. */
export function viewWalkie(roomId: string | null = null): void {
    defaultDispatcher.dispatch({ action: PSST_VIEW_WALKIE, room_id: roomId });
}
