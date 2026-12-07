/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, F): walkie-talkie rooms — recognising the hidden PTT rooms, the parent's on/off state (admins only),
 * creating the PTT room, the room push rule that keeps floor events silent, and the iOS wake request.
 */

import { type MatrixClient, PushRuleKind, type Room, type RoomState, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import {
    isPttParentOn,
    parsePttParent,
    parsePttRoomParent,
    pttCreateRoomOptions,
    pttParentContent,
    pttWakeBody,
    pttWakeUrl,
    PSST_PTT_ROOM_STATE_TYPE,
    PSST_PTT_STATE_TYPE,
    type PttParentState,
} from "./pttCodec";
import DMRoomMap from "../../utils/DMRoomMap";
import { viaServerOf } from "../communities/communities";
import { isPsstPttRoom } from "./pttRoomType";
import { parseWalkieMarker, PSST_WALKIE_STATE_TYPE } from "./walkieCodec";

export { isPsstPttRoom, isPsstPttRoomId } from "./pttRoomType";

function parentStateEvent(state: RoomState | null | undefined): MatrixEvent | null {
    return state?.getStateEvents(PSST_PTT_STATE_TYPE, "") ?? null;
}

export function pttStateOfRoom(room: Room | null | undefined): PttParentState | null {
    return parsePttParent(parentStateEvent(room?.currentState)?.getContent());
}

/** The PTT room of a parent when the walkie-talkie is on, else null. */
export function activePttRoomIdOf(room: Room | null | undefined): string | null {
    const state = pttStateOfRoom(room);
    return isPttParentOn(state) ? state.roomId : null;
}

/**
 * Where the walkie-talkie may be: groups and channels — not communities or PTT rooms themselves. PSST (R-2701-UX, A0,
 * A5): a direct chat only when it was created as a 1:1 walkie-talkie (marker) or it is already on there.
 */
export function canHavePtt(room: Room): boolean {
    if (room.isSpaceRoom() || isPsstPttRoom(room)) return false;
    if (DMRoomMap.shared()?.getUserIdForRoomId(room.roomId)) {
        const marker = parseWalkieMarker(room.currentState.getStateEvents(PSST_WALKIE_STATE_TYPE, "")?.getContent());
        return marker !== null || activePttRoomIdOf(room) !== null;
    }
    return true;
}

/** Only admins (power level ≥ 50, who may send the state event) turn the walkie-talkie on or off. */
export function canChangePtt(room: Room, client: MatrixClient): boolean {
    const me = client.getUserId();
    if (!me || room.getMyMembership() !== KnownMembership.Join) return false;
    const level = room.getMember(me)?.powerLevel ?? 0;
    return level >= 50 && room.currentState.maySendStateEvent(PSST_PTT_STATE_TYPE, me);
}

/**
 * An existing PTT room to reuse when turning the walkie-talkie on again: the current or the previous `room_id`, else a
 * known PTT room that names this parent.
 */
export function pttRoomIdToReuse(client: MatrixClient, room: Room): string | null {
    const ev = parentStateEvent(room.currentState);
    const current = parsePttParent(ev?.getContent());
    if (current?.roomId) return current.roomId;
    const previous = parsePttParent(ev?.getPrevContent());
    if (previous?.roomId) return previous.roomId;
    for (const other of client.getRooms()) {
        if (!isPsstPttRoom(other)) continue;
        const parent = parsePttRoomParent(
            other.currentState.getStateEvents(PSST_PTT_ROOM_STATE_TYPE, "")?.getContent(),
        );
        if (parent === room.roomId) return other.roomId;
    }
    return null;
}

/**
 * PSST (R-2701, F): whether the user created the room (room v12: the sender of `m.room.create`, or one of its
 * `additional_creators`). The creator is the only member who may invite (power level 50), so the creator stays in the PTT
 * room: a restricted join needs a joined member who may invite, and a PTT room without its creator cannot be joined.
 */
export function isRoomCreator(room: Room | null | undefined, userId: string | null | undefined): boolean {
    if (!room || !userId) return false;
    const create = room.currentState?.getStateEvents("m.room.create", "");
    if (!create) return false;
    if (create.getSender() === userId) return true;
    const additional = create.getContent()["additional_creators"];
    return Array.isArray(additional) && additional.includes(userId);
}

/**
 * PSST (R-2701, F): whether a PTT room to reuse can still be joined. A PTT room left by everyone (also its creator, as the
 * first 27.01 web builds did) can never be joined again: then a new one is created. A probe join is left again unless the
 * user was in the room before or created it.
 */
async function canReusePttRoom(client: MatrixClient, pttRoomId: string): Promise<boolean> {
    if (client.getRoom(pttRoomId)?.getMyMembership() === KnownMembership.Join) return true;
    try {
        await client.joinRoom(pttRoomId, { viaServers: [viaServerOf(client.getSafeUserId())] });
    } catch (e) {
        logger.warn("psst ptt: the PTT room to reuse cannot be joined, creating a new one", e);
        return false;
    }
    if (!isRoomCreator(client.getRoom(pttRoomId), client.getUserId())) {
        await client.leave(pttRoomId).catch((e) => logger.warn("psst ptt: leaving the probed PTT room failed", e));
    }
    return true;
}

/** Turns the walkie-talkie on (creating the PTT room, or reusing it) or off (the PTT room stays). */
export async function setPttEnabled(client: MatrixClient, room: Room, enabled: boolean): Promise<void> {
    if (!enabled) {
        await client.sendStateEvent(room.roomId, PSST_PTT_STATE_TYPE as never, pttParentContent(false) as never, "");
        return;
    }
    let pttRoomId = pttRoomIdToReuse(client, room);
    if (pttRoomId && !(await canReusePttRoom(client, pttRoomId))) pttRoomId = null;
    if (!pttRoomId) {
        const created = await client.createRoom(pttCreateRoomOptions(room.roomId));
        pttRoomId = created.room_id;
    }
    await client.sendStateEvent(
        room.roomId,
        PSST_PTT_STATE_TYPE as never,
        pttParentContent(true, pttRoomId) as never,
        "",
    );
}

/** `PUT /pushrules/global/room/<ptt>` `{"actions":[]}`: floor events (and the call) never notify. */
export async function silencePttRoom(client: MatrixClient, pttRoomId: string): Promise<void> {
    await client.addPushRule("global", PushRuleKind.RoomSpecific, pttRoomId, { actions: [] });
}

/** Wakes the iOS devices of the PTT room (psst server, optional): fire and forget, every failure is ignored. */
export function sendPttWake(client: MatrixClient, pttRoomId: string, fetchFn: typeof fetch = fetch): void {
    try {
        const token = client.getAccessToken();
        if (!token) return;
        fetchFn(pttWakeUrl(client.getHomeserverUrl()), {
            method: "POST",
            mode: "cors",
            credentials: "omit",
            keepalive: true,
            headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(pttWakeBody(pttRoomId)),
        }).catch((e) => logger.debug("psst ptt: wake failed (ignored)", e));
    } catch (e) {
        logger.debug("psst ptt: wake failed (ignored)", e);
    }
}
