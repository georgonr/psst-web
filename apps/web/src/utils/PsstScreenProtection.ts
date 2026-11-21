/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (D96): in psst desktop, tell the main process whether the chat shown now has screen protection
 * (`eu.macet.psst.screen_protection`), so the window is excluded from screen capture while it is open
 * (apps/desktop/src/psst-screen-protection.ts). Watches the open room (RoomViewStore) and its state.
 * Nothing to do in a browser, where it can't be enforced.
 */

import { type MatrixClient, type MatrixEvent, RoomStateEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { UPDATE_EVENT } from "../stores/AsyncStore";
import { type RoomViewStore } from "../stores/RoomViewStore";
import { isScreenProtectionEnabled, PSST_SCREEN_PROTECTION_EVENT_TYPE } from "./psstRoomPrivacy";

function getIpc(): ((enabled: boolean) => Promise<boolean>) | null {
    const electron = window.electron;
    if (!electron?.psstScreenProtection) return null;
    return (enabled) => electron.psstScreenProtection!(enabled);
}

/**
 * Start watching. Returns a function that stops watching and turns the chat protection off again.
 */
export function startPsstScreenProtection(client: MatrixClient, roomViewStore: RoomViewStore): () => void {
    const ipc = getIpc();
    if (!ipc) return () => {};

    let last: boolean | undefined;
    const send = (enabled: boolean): void => {
        if (enabled === last) return;
        last = enabled;
        ipc(enabled).catch((e) => logger.warn("psst: failed to set screen protection", e));
    };

    const update = (): void => {
        const roomId = roomViewStore.getRoomId();
        const room = roomId ? client.getRoom(roomId) : null;
        send(isScreenProtectionEnabled(room?.currentState));
    };
    const onStateEvent = (ev: MatrixEvent): void => {
        if (ev.getType() === PSST_SCREEN_PROTECTION_EVENT_TYPE && ev.getRoomId() === roomViewStore.getRoomId()) {
            update();
        }
    };

    roomViewStore.on(UPDATE_EVENT, update);
    client.on(RoomStateEvent.Events, onStateEvent);
    update();

    return () => {
        roomViewStore.off(UPDATE_EVENT, update);
        client.off(RoomStateEvent.Events, onStateEvent);
        send(false);
    };
}
