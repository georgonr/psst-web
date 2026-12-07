/*
 * Copyright 2026 Element Creations Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

import { type Room } from "matrix-js-sdk/src/matrix";

import { isLocalRoom } from "../../utils/localRoom/isLocalRoom";
import { PsstNicknameStore } from "../../psst/contacts/nicknameStore";
import { isPsstPttRoom } from "../../psst/ptt/pttRoomType";

/**
 * Determines whether a room should be visible in the room list
 * @param room - The room to check for visibility
 */
export function isRoomVisible(room?: Room): boolean {
    if (!room) return false;

    // hide space rooms as they'll be shown in the SpacePanel
    if (room.isSpaceRoom()) return false;

    // local rooms shouldn't show up anywhere
    if (isLocalRoom(room)) return false;

    // PSST (R-2612, L2-19): the private encrypted room with the custom contact names ("psst: súkromné nastavenia",
    // recognised by the ID in account data `eu.macet.psst.private_store`, not by its name)
    if (PsstNicknameStore.instance.isPrivateStoreRoom(room.roomId)) return false;

    // PSST (R-2701, F): walkie-talkie rooms (create type `eu.macet.psst.ptt`) are never listed
    if (isPsstPttRoom(room)) return false;

    return true; // default
}
