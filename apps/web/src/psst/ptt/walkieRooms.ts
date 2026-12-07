/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A0): walkie-talkie rooms on top of the js-sdk — which rooms the Walkie-talkie tab lists, creating
 * the three kinds (step 1 `createRoom` with the marker, step 2 the existing enable flow), finishing a setup whose
 * step 2 failed, and reusing the 1:1 walkie-talkie.
 */

import { EventType, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { setDMRoom } from "../../Rooms";
import { viaServerOf } from "../communities/communities";
import { communityRooms } from "../communities/communityEvents";
import { activePttRoomIdOf, canChangePtt, canHavePtt, isRoomCreator, setPttEnabled } from "./pttRooms";
import { isPsstPttRoom } from "./pttRoomType";
import { PSST_PTT_STATE_TYPE } from "./pttCodec";
import {
    parseWalkieMarker,
    PSST_WALKIE_STATE_TYPE,
    walkieCommunityCreateOptions,
    walkieDirectCreateOptions,
    walkieGroupCreateOptions,
    walkieSpaceChildContent,
    type WalkieMarker,
} from "./walkieCodec";
import { findDirectWalkie, isListedWalkie, needsWalkieSetup, type WalkieCandidate } from "./walkieList";

/** The walkie-room marker of a room (for an invite: from its stripped state, when the server includes it). */
export function walkieMarkerOf(room: Room | null | undefined): WalkieMarker | null {
    return parseWalkieMarker(room?.currentState?.getStateEvents(PSST_WALKIE_STATE_TYPE, "")?.getContent());
}

export function walkieCandidateOf(room: Room): WalkieCandidate {
    return {
        roomId: room.roomId,
        membership: room.getMyMembership(),
        isPttRoom: isPsstPttRoom(room),
        pttEnabled: activePttRoomIdOf(room) !== null,
        markerKind: walkieMarkerOf(room)?.kind ?? null,
        pttSet: Object.keys(room.currentState?.getStateEvents(PSST_PTT_STATE_TYPE, "")?.getContent() ?? {}).length > 0,
    };
}

/** A0.2: the rooms of the Walkie-talkie tab (unsorted), pending marker invites included. */
export function walkieRooms(client: MatrixClient): Room[] {
    return client.getRooms().filter((room) => !room.isSpaceRoom() && isListedWalkie(walkieCandidateOf(room)));
}

/** A0.3: the marker without the walkie-talkie: setup to finish (by the creator or an admin). */
export function walkieNeedsSetup(room: Room): boolean {
    return needsWalkieSetup(walkieCandidateOf(room));
}

export function canFinishWalkieSetup(client: MatrixClient, room: Room): boolean {
    return canChangePtt(room, client) || isRoomCreator(room, client.getUserId());
}

/** Waits until the sync brings a joined room with its state (a room created a moment ago). */
export async function waitForJoinedRoom(client: MatrixClient, roomId: string, timeoutMs = 20_000): Promise<Room> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const room = client.getRoom(roomId);
        if (
            room?.getMyMembership() === KnownMembership.Join &&
            room.currentState.getStateEvents(EventType.RoomCreate, "")
        ) {
            return room;
        }
        if (Date.now() > deadline) throw new Error("the new room did not arrive");
        await new Promise((r) => window.setTimeout(r, 200));
    }
}

/** Step 2 for a room that has the marker but no walkie-talkie yet; false when not allowed or it failed. */
export async function finishWalkieSetup(client: MatrixClient, room: Room): Promise<boolean> {
    if (!walkieNeedsSetup(room) || !canFinishWalkieSetup(client, room)) return false;
    try {
        await setPttEnabled(client, room, true);
        return true;
    } catch (e) {
        logger.warn("psst walkie: finishing the setup failed", e);
        return false;
    }
}

/** A0.3 reuse rule for the 1:1 walkie-talkie with `userId`. */
export function existingDirectWalkie(client: MatrixClient, userId: string): string | null {
    const me = client.getUserId();
    const rooms = client.getRooms().map((room) => ({
        roomId: room.roomId,
        membership: room.getMyMembership(),
        markerKind: walkieMarkerOf(room)?.kind ?? null,
        others: room.currentState
            .getMembers()
            .filter((m) => m.userId !== me)
            .map((m) => ({ userId: m.userId, membership: m.membership ?? "" })),
    }));
    return findDirectWalkie(rooms, userId);
}

export type WalkieCreateRequest =
    | { kind: "direct"; userId: string }
    | { kind: "group"; name: string; invite: string[] }
    | { kind: "community"; spaceId: string; name: string }
    | { kind: "existing"; roomId: string };

export interface WalkieCreateResult {
    roomId: string;
    /** Step 2 (the PTT room and `eu.macet.psst.ptt`) worked; otherwise it is retried when the room is opened. */
    enabled: boolean;
    /** A 1:1 walkie-talkie that already existed was reused. */
    reused?: boolean;
}

/**
 * Creates a walkie-talkie: (1) `createRoom` with the marker (direct: also `m.direct`; community: also `m.space.child`
 * in the space), (2) the enable flow. "existing" only turns it on in a group / channel where I am an admin.
 */
export async function createWalkie(client: MatrixClient, request: WalkieCreateRequest): Promise<WalkieCreateResult> {
    let roomId: string;
    switch (request.kind) {
        case "direct": {
            const existing = existingDirectWalkie(client, request.userId);
            if (existing) {
                const room = client.getRoom(existing);
                const enabled =
                    room?.getMyMembership() === KnownMembership.Join
                        ? activePttRoomIdOf(room) !== null || (await finishWalkieSetup(client, room))
                        : false;
                return { roomId: existing, enabled, reused: true };
            }
            roomId = (await client.createRoom(walkieDirectCreateOptions(request.userId))).room_id;
            await setDMRoom(client, roomId, request.userId).catch((e) =>
                logger.warn("psst walkie: adding the room to m.direct failed", e),
            );
            break;
        }
        case "group":
            roomId = (await client.createRoom(walkieGroupCreateOptions(request.name, request.invite))).room_id;
            break;
        case "community": {
            const via = [viaServerOf(client.getSafeUserId())];
            roomId = (await client.createRoom(walkieCommunityCreateOptions(request.name, request.spaceId, via)))
                .room_id;
            await client.sendStateEvent(request.spaceId, EventType.SpaceChild, walkieSpaceChildContent(via), roomId);
            break;
        }
        case "existing": {
            const room = client.getRoom(request.roomId);
            if (!room || !canHavePtt(room) || !canChangePtt(room, client)) throw new Error("not allowed");
            await setPttEnabled(client, room, true);
            return { roomId: room.roomId, enabled: true };
        }
    }
    try {
        const room = await waitForJoinedRoom(client, roomId);
        await setPttEnabled(client, room, true);
        return { roomId, enabled: true };
    } catch (e) {
        logger.warn("psst walkie: step 2 (turning the walkie-talkie on) failed, retried when the room is opened", e);
        return { roomId, enabled: false };
    }
}

/** Communities where I may add a room (PL ≥ 50 in the space): offered by "For a community". */
export function walkieCommunities(client: MatrixClient): Room[] {
    const me = client.getSafeUserId();
    return client
        .getRooms()
        .filter(
            (room) =>
                room.isSpaceRoom() &&
                room.getMyMembership() === KnownMembership.Join &&
                (room.getMember(me)?.powerLevel ?? 0) >= 50 &&
                room.currentState.maySendStateEvent(EventType.SpaceChild, me),
        )
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** The groups / channels of a community where I may turn the walkie-talkie on (PL ≥ 50) and it is still off. */
export function walkieEnableCandidates(client: MatrixClient, space: Room): Room[] {
    return communityRooms(client, space).filter(
        (room) =>
            room.roomId !== space.roomId &&
            !room.isSpaceRoom() &&
            room.getMyMembership() === KnownMembership.Join &&
            canHavePtt(room) &&
            canChangePtt(room, client) &&
            activePttRoomIdOf(room) === null,
    );
}
