/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, F): recognising walkie-talkie rooms, which psst never lists (room list, search, spotlight, forward).
 * Kept free of app imports, since the room list stores import it.
 */

import { EventType, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import { PSST_PTT_ROOM_TYPE } from "./pttCodec";

/** Whether the room is a walkie-talkie room (create type `eu.macet.psst.ptt`). */
export function isPsstPttRoom(room: Room | null | undefined): boolean {
    if (!room) return false;
    const create = room.currentState?.getStateEvents(EventType.RoomCreate, "");
    return create?.getContent()["type"] === PSST_PTT_ROOM_TYPE;
}

export function isPsstPttRoomId(client: MatrixClient | null | undefined, roomId: string | null | undefined): boolean {
    return !!client && !!roomId && isPsstPttRoom(client.getRoom(roomId));
}
