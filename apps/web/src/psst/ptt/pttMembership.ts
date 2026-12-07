/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A0.4): PTT-room membership is kept after disconnecting, so the Walkie-talkie tab can show who is
 * connected and who speaks. The hidden PTT room is left only when the user leaves the parent, or when the parent turns
 * the walkie-talkie off (or points it to another PTT room). The room push rule `{"actions":[]}` keeps the floor events
 * silent meanwhile.
 */

import {
    ClientEvent,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    RoomEvent,
    RoomStateEvent,
    SyncState,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { parsePttRoomParent, PSST_PTT_ROOM_STATE_TYPE, PSST_PTT_STATE_TYPE } from "./pttCodec";
import { pttStateOfRoom } from "./pttRooms";
import { isPsstPttRoom } from "./pttRoomType";
import { PsstPttSession } from "./pttSession";
import { shouldLeavePttRoom } from "./walkieList";

function parentIdOf(pttRoom: Room): string | null {
    return parsePttRoomParent(pttRoom.currentState.getStateEvents(PSST_PTT_ROOM_STATE_TYPE, "")?.getContent());
}

export function startPsstPttMembership(client: MatrixClient): () => void {
    const leaving = new Set<string>();
    let timer: number | undefined;
    let stopped = false;

    const synced = (): boolean => {
        const state = client.getSyncState();
        return state === SyncState.Prepared || state === SyncState.Syncing;
    };

    const check = (): void => {
        timer = undefined;
        if (stopped || !synced()) return;
        for (const room of client.getRooms()) {
            if (!isPsstPttRoom(room) || room.getMyMembership() !== KnownMembership.Join) continue;
            if (leaving.has(room.roomId)) continue;
            const parentId = parentIdOf(room);
            if (!parentId) continue;
            const parent = client.getRoom(parentId);
            // After the first sync every joined room is known: a parent that is not is one we are not in.
            const membership = parent ? parent.getMyMembership() : KnownMembership.Leave;
            if (!shouldLeavePttRoom(membership, pttStateOfRoom(parent), room.roomId)) continue;
            leaving.add(room.roomId);
            logger.info("psst ptt: leaving the PTT room of a parent we left / that turned the walkie-talkie off");
            const session = PsstPttSession.instance;
            const hangUp = session.view.pttRoomId === room.roomId ? session.leave() : Promise.resolve();
            void hangUp
                .then(() => client.leave(room.roomId))
                .catch((e) => logger.warn("psst ptt: leaving the PTT room failed", e))
                .finally(() => leaving.delete(room.roomId));
        }
    };
    const schedule = (): void => {
        if (stopped || timer !== undefined) return;
        timer = window.setTimeout(check, 1500);
    };
    const onState = (ev: MatrixEvent): void => {
        if (ev.getType() === PSST_PTT_STATE_TYPE) schedule();
    };
    const onSync = (state: SyncState, prev: SyncState | null): void => {
        if (state === SyncState.Prepared || (state === SyncState.Syncing && prev !== SyncState.Syncing)) schedule();
    };

    client.on(RoomStateEvent.Events, onState);
    client.on(RoomEvent.MyMembership, schedule);
    client.on(ClientEvent.Sync, onSync);
    schedule();
    return () => {
        stopped = true;
        window.clearTimeout(timer);
        client.off(RoomStateEvent.Events, onState);
        client.off(RoomEvent.MyMembership, schedule);
        client.off(ClientEvent.Sync, onSync);
    };
}
