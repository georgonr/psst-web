/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A0): the walkie-talkie as its own feature — the wire format shared with psst iOS and Android
 * (spec r2701ux-spec.md A0):
 *  - the walkie-room marker: state `eu.macet.psst.walkie` (state key "") `{"kind":"direct|group|community","version":1}`,
 *    set in `initial_state` of `createRoom`. It only says "created as a walkie-talkie"; 26.12 shows an ordinary
 *    encrypted chat;
 *  - the `createRoom` bodies of the three kinds (direct 1:1, group, new room for a whole community) and the
 *    `m.space.child` of a community room.
 * The walkie-talkie itself (PTT room, parent state, floor) stays as in `pttCodec.ts`.
 */

import { type ICreateRoomOpts, type ICreateRoomStateEvent, Preset, Visibility } from "matrix-js-sdk/src/matrix";

import { isJsonObject, jsonInt } from "../psstText";

export const PSST_WALKIE_STATE_TYPE = "eu.macet.psst.walkie";
export const PSST_WALKIE_VERSION = 1;

export type WalkieKind = "direct" | "group" | "community";
export const WALKIE_KINDS: readonly WalkieKind[] = ["direct", "group", "community"];

export interface WalkieMarker {
    kind: WalkieKind;
    version: number;
}

/** `eu.macet.psst.walkie` content. */
export function walkieMarkerContent(kind: WalkieKind): { kind: WalkieKind; version: number } {
    return { kind, version: PSST_WALKIE_VERSION };
}

/** Reads `eu.macet.psst.walkie`; null when it is not a marker (also an unknown kind). */
export function parseWalkieMarker(content: unknown): WalkieMarker | null {
    if (!isJsonObject(content)) return null;
    const kind = content["kind"];
    if (typeof kind !== "string" || !(WALKIE_KINDS as readonly string[]).includes(kind)) return null;
    const version = jsonInt(content["version"]) ?? PSST_WALKIE_VERSION;
    return { kind: kind as WalkieKind, version };
}

const ENCRYPTION_STATE: ICreateRoomStateEvent = {
    type: "m.room.encryption",
    state_key: "",
    content: { algorithm: "m.megolm.v1.aes-sha2" },
};

function markerState(kind: WalkieKind): ICreateRoomStateEvent {
    return { type: PSST_WALKIE_STATE_TYPE, state_key: "", content: walkieMarkerContent(kind) };
}

/** 1:1 walkie-talkie: a trusted private DM (added to `m.direct` by the caller). */
export function walkieDirectCreateOptions(otherUserId: string): ICreateRoomOpts {
    return {
        preset: Preset.TrustedPrivateChat,
        is_direct: true,
        invite: [otherUserId],
        visibility: Visibility.Private,
        initial_state: [ENCRYPTION_STATE, markerState("direct")],
    };
}

/** Walkie-talkie room with several people (the name is required in the UI). */
export function walkieGroupCreateOptions(name: string, invite: string[]): ICreateRoomOpts {
    return {
        preset: Preset.PrivateChat,
        name: name.trim(),
        invite: [...invite],
        visibility: Visibility.Private,
        initial_state: [ENCRYPTION_STATE, markerState("group")],
    };
}

/** New walkie-talkie room for a whole community: restricted to the space members, with the canonical parent. */
export function walkieCommunityCreateOptions(name: string, spaceId: string, via: string[]): ICreateRoomOpts {
    return {
        name: name.trim(),
        visibility: Visibility.Private,
        initial_state: [
            ENCRYPTION_STATE,
            markerState("community"),
            {
                type: "m.room.join_rules",
                state_key: "",
                content: { allow: [{ room_id: spaceId, type: "m.room_membership" }], join_rule: "restricted" },
            },
            { type: "m.space.parent", state_key: spaceId, content: { canonical: true, via: [...via] } },
        ],
    };
}

/** `m.space.child` of the new community room, sent in the space (needs PL ≥ 50 there). */
export function walkieSpaceChildContent(via: string[]): { via: string[] } {
    return { via: [...via] };
}
