/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A0.2, A0.3, A2): the pure logic of the Walkie-talkie tab — which rooms it lists, their order, and
 * which existing 1:1 walkie-talkie to reuse. No client here, so it is tested against the spec.
 */

import { type PttParentState } from "./pttCodec";
import { type WalkieKind } from "./walkieCodec";

export interface WalkieCandidate {
    roomId: string;
    /** My membership in the room ("join", "invite", …). */
    membership: string;
    /** A hidden PTT room itself (create type `eu.macet.psst.ptt`): never listed. */
    isPttRoom: boolean;
    /** The parent state `eu.macet.psst.ptt` has `enabled:true`. */
    pttEnabled: boolean;
    /** The walkie-room marker, when the room has one (also seen in an invite's stripped state). */
    markerKind: WalkieKind | null;
    /** PSST (R-2701-UX QA): `eu.macet.psst.ptt` is set at all (on or off); an admin turned it off when not enabled. */
    pttSet?: boolean;
}

/**
 * A0.2: every joined room (never a PTT room) whose walkie-talkie is on, plus pending invites to rooms with the marker
 * (Accept / Decline).
 */
export function isListedWalkie(c: WalkieCandidate): boolean {
    if (c.isPttRoom) return false;
    if (c.membership === "join") return c.pttEnabled;
    if (c.membership === "invite") return c.markerKind !== null;
    return false;
}

/**
 * A0.3: the marker without `eu.macet.psst.ptt` means "finish setup" (step 2 failed or is still running). A walkie room
 * an admin turned off (`{"enabled":false}`) is not set up again (PSST R-2701-UX QA: the creator's client re-enabled it).
 */
export function needsWalkieSetup(c: WalkieCandidate): boolean {
    return c.membership === "join" && !c.isPttRoom && c.markerKind !== null && !c.pttEnabled && !c.pttSet;
}

export interface WalkieSortable {
    roomId: string;
    name: string;
    /** I am connected to its walkie-talkie. */
    meConnected: boolean;
    /** Users with a current MatrixRTC membership in its PTT room. */
    connectedCount: number;
    /** Last activity (timestamp of the last event), 0 when unknown. */
    lastActivityTs: number;
    /** A pending invite: listed after the rooms I am in. */
    invite?: boolean;
}

/** A2: rooms where I am connected, then rooms with anyone connected, then by last activity; invites last. */
export function compareWalkies(a: WalkieSortable, b: WalkieSortable): number {
    if (!!a.invite !== !!b.invite) return a.invite ? 1 : -1;
    if (a.meConnected !== b.meConnected) return a.meConnected ? -1 : 1;
    const aAny = a.connectedCount > 0;
    const bAny = b.connectedCount > 0;
    if (aAny !== bAny) return aAny ? -1 : 1;
    if (a.lastActivityTs !== b.lastActivityTs) return b.lastActivityTs - a.lastActivityTs;
    const byName = a.name.localeCompare(b.name);
    return byName !== 0 ? byName : a.roomId < b.roomId ? -1 : a.roomId > b.roomId ? 1 : 0;
}

export function sortWalkies<T extends WalkieSortable>(rows: readonly T[]): T[] {
    return [...rows].sort(compareWalkies);
}

export interface DirectWalkieCandidate {
    roomId: string;
    /** My membership. */
    membership: string;
    markerKind: WalkieKind | null;
    /** The other members (not me) with their membership. */
    others: { userId: string; membership: string }[];
}

/**
 * A0.3 reuse rule: an existing joined / invited room with marker kind `direct` whose only other member (joined or
 * invited) is that user. When several match, the first in the given order wins.
 */
export function findDirectWalkie(rooms: readonly DirectWalkieCandidate[], otherUserId: string): string | null {
    for (const room of rooms) {
        if (room.markerKind !== "direct") continue;
        if (room.membership !== "join" && room.membership !== "invite") continue;
        const present = room.others.filter((m) => m.membership === "join" || m.membership === "invite");
        if (present.length === 1 && present[0].userId === otherUserId) return room.roomId;
    }
    return null;
}

/** The names for „Pripojení: Ana, Ben“: me first as "you" is left to the UI; here sorted, the speaker first. */
export function orderConnected(userIds: readonly string[], speakerId: string | null): string[] {
    const unique = [...new Set(userIds)];
    if (speakerId && unique.includes(speakerId)) {
        return [speakerId, ...unique.filter((id) => id !== speakerId)];
    }
    return unique;
}

/**
 * PSST (R-2701-UX, A0.4): whether to leave a joined PTT room. `parentMembership` is my membership in its parent, or "unknown" while the parent
 * is not known (or the client has not synced yet), `parentState` its `eu.macet.psst.ptt`.
 */
export function shouldLeavePttRoom(
    parentMembership: string | "unknown",
    parentState: PttParentState | null,
    pttRoomId: string,
): boolean {
    if (parentMembership === "leave" || parentMembership === "ban") return true;
    if (parentMembership !== "join" || !parentState) return false;
    if (!parentState.enabled) return true;
    return !!parentState.roomId && parentState.roomId !== pttRoomId;
}
