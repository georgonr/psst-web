/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, F): the wire format of the walkie-talkie ("Vysielačka"), byte-compatible with psst iOS and Android
 * (spec r2701-spec-ptt.md):
 *  - the parent group / channel: state `eu.macet.psst.ptt` (state key "") —
 *    on `{"enabled":true,"room_id":"!ptt…","version":1}`, off `{"enabled":false,"version":1}`;
 *  - the dedicated PTT room: create type `eu.macet.psst.ptt`, state `eu.macet.psst.ptt_room`
 *    `{"parent":"!parent…","version":1}`;
 *  - the floor: encrypted timeline events `eu.macet.psst.ptt_floor` `{"action":"take"|"release","seq":<int>,"version":1}`;
 *  - the iOS wake request: `POST /_psst/ptt/wake` `{"room_id":"!ptt…"}`.
 */

import { type ICreateRoomOpts, Preset, Visibility } from "matrix-js-sdk/src/matrix";

import { isJsonObject, jsonBool, jsonInt } from "../psstText";

/** Create type of the PTT room, and the state type of the parent. */
export const PSST_PTT_ROOM_TYPE = "eu.macet.psst.ptt";
export const PSST_PTT_STATE_TYPE = "eu.macet.psst.ptt";
export const PSST_PTT_ROOM_STATE_TYPE = "eu.macet.psst.ptt_room";
export const PSST_PTT_FLOOR_TYPE = "eu.macet.psst.ptt_floor";
export const PSST_PTT_VERSION = 1;
/** The name of the PTT room (the same on every platform; nobody sees it in psst). */
export const PSST_PTT_ROOM_NAME = "Vysielačka";
/** Longest transmission; then the floor is released automatically. */
export const PSST_PTT_MAX_TRANSMISSION_MS = 60_000;

export interface PttParentState {
    enabled: boolean;
    /** The PTT room, when on (and kept from an earlier "on" by whoever reads it, see `pttRoomIdToReuse`). */
    roomId?: string;
}

export type PttFloorAction = "take" | "release";

export interface PttFloorContent {
    action: PttFloorAction;
    seq: number;
}

/** `eu.macet.psst.ptt` content of the parent. */
export function pttParentContent(enabled: true, roomId: string): { enabled: true; room_id: string; version: number };
export function pttParentContent(enabled: false): { enabled: false; version: number };
export function pttParentContent(enabled: boolean, roomId?: string): Record<string, unknown> {
    if (enabled) return { enabled: true, room_id: roomId, version: PSST_PTT_VERSION };
    return { enabled: false, version: PSST_PTT_VERSION };
}

/** Reads `eu.macet.psst.ptt`; null when the content is not one (no `enabled`). */
export function parsePttParent(content: unknown): PttParentState | null {
    if (!isJsonObject(content)) return null;
    const enabled = jsonBool(content["enabled"]);
    if (enabled === undefined) return null;
    const roomId =
        typeof content["room_id"] === "string" && content["room_id"].startsWith("!") ? content["room_id"] : undefined;
    return roomId ? { enabled, roomId } : { enabled };
}

/** Whether the walkie-talkie is usable: on, with a PTT room. */
export function isPttParentOn(state: PttParentState | null | undefined): state is PttParentState & { roomId: string } {
    return !!state?.enabled && !!state.roomId;
}

/** `eu.macet.psst.ptt_room` content of the PTT room. */
export function pttRoomContent(parentRoomId: string): { parent: string; version: number } {
    return { parent: parentRoomId, version: PSST_PTT_VERSION };
}

export function parsePttRoomParent(content: unknown): string | null {
    if (!isJsonObject(content)) return null;
    const parent = content["parent"];
    return typeof parent === "string" && parent.startsWith("!") ? parent : null;
}

/** `POST /createRoom` of the PTT room for a parent. No `users` in the power levels: room v12 rejects the creator. */
export function pttCreateRoomOptions(parentRoomId: string): ICreateRoomOpts {
    return {
        creation_content: { type: PSST_PTT_ROOM_TYPE },
        name: PSST_PTT_ROOM_NAME,
        preset: Preset.PrivateChat,
        visibility: Visibility.Private,
        initial_state: [
            {
                type: "m.room.join_rules",
                state_key: "",
                content: { allow: [{ room_id: parentRoomId, type: "m.room_membership" }], join_rule: "restricted" },
            },
            { type: "m.room.history_visibility", state_key: "", content: { history_visibility: "joined" } },
            { type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } },
            { type: PSST_PTT_ROOM_STATE_TYPE, state_key: "", content: pttRoomContent(parentRoomId) },
        ],
        power_level_content_override: {
            events_default: 0,
            state_default: 50,
            invite: 50,
            events: { "org.matrix.msc3401.call.member": 0, "m.call.member": 0 },
        },
    };
}

export function pttFloorContent(
    action: PttFloorAction,
    seq: number,
): { action: PttFloorAction; seq: number; version: number } {
    return { action, seq, version: PSST_PTT_VERSION };
}

/** Reads an `eu.macet.psst.ptt_floor` content; null for anything else. */
export function parsePttFloor(content: unknown): PttFloorContent | null {
    if (!isJsonObject(content)) return null;
    const action = content["action"];
    if (action !== "take" && action !== "release") return null;
    const seq = jsonInt(content["seq"]);
    if (seq === undefined || seq !== content["seq"]) return null;
    return { action, seq };
}

/** Body of `POST /_psst/ptt/wake`. */
export function pttWakeBody(pttRoomId: string): { room_id: string } {
    return { room_id: pttRoomId };
}

/** `https://chat.psst.pro/_psst/ptt/wake` from the homeserver base URL. */
export function pttWakeUrl(homeserverUrl: string): string {
    return homeserverUrl.replace(/\/+$/, "") + "/_psst/ptt/wake";
}
