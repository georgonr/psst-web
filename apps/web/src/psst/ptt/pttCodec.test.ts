/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";

import { stableJson } from "../test/stableJson";
import {
    isPttParentOn,
    parsePttFloor,
    parsePttParent,
    parsePttRoomParent,
    pttCreateRoomOptions,
    pttFloorContent,
    pttParentContent,
    pttRoomContent,
    pttWakeBody,
    pttWakeUrl,
    PSST_PTT_FLOOR_TYPE,
    PSST_PTT_ROOM_STATE_TYPE,
    PSST_PTT_ROOM_TYPE,
    PSST_PTT_STATE_TYPE,
} from "./pttCodec";

/** The exact createRoom JSON of the spec (r2701-spec-ptt.md), with "<parent>" filled in. */
const SPEC_CREATE_ROOM = `{"creation_content":{"type":"eu.macet.psst.ptt"},"name":"Vysielačka","preset":"private_chat","visibility":"private",
 "initial_state":[
  {"type":"m.room.join_rules","state_key":"","content":{"allow":[{"room_id":"!parent:psst.pro","type":"m.room_membership"}],"join_rule":"restricted"}},
  {"type":"m.room.history_visibility","state_key":"","content":{"history_visibility":"joined"}},
  {"type":"m.room.encryption","state_key":"","content":{"algorithm":"m.megolm.v1.aes-sha2"}},
  {"type":"eu.macet.psst.ptt_room","state_key":"","content":{"parent":"!parent:psst.pro","version":1}}],
 "power_level_content_override":{"events_default":0,"state_default":50,"invite":50,
   "events":{"org.matrix.msc3401.call.member":0,"m.call.member":0}}}`;

describe("walkie-talkie codec", () => {
    it("uses the spec's event types", () => {
        expect(PSST_PTT_ROOM_TYPE).toBe("eu.macet.psst.ptt");
        expect(PSST_PTT_STATE_TYPE).toBe("eu.macet.psst.ptt");
        expect(PSST_PTT_ROOM_STATE_TYPE).toBe("eu.macet.psst.ptt_room");
        expect(PSST_PTT_FLOOR_TYPE).toBe("eu.macet.psst.ptt_floor");
    });

    it("encodes the parent state exactly (sorted keys)", () => {
        expect(stableJson(pttParentContent(true, "!ptt:psst.pro"))).toBe(
            '{"enabled":true,"room_id":"!ptt:psst.pro","version":1}',
        );
        expect(stableJson(pttParentContent(false))).toBe('{"enabled":false,"version":1}');
    });

    it("decodes the parent state", () => {
        expect(parsePttParent(JSON.parse('{"enabled":true,"room_id":"!ptt:psst.pro","version":1}'))).toEqual({
            enabled: true,
            roomId: "!ptt:psst.pro",
        });
        expect(parsePttParent(JSON.parse('{"enabled":false,"version":1}'))).toEqual({ enabled: false });
        expect(parsePttParent({ enabled: 1, room_id: "!x" })).toEqual({ enabled: true, roomId: "!x" });
        expect(parsePttParent({ room_id: "!x" })).toBeNull();
        expect(parsePttParent({ enabled: true, room_id: "not a room" })).toEqual({ enabled: true });
        expect(parsePttParent(null)).toBeNull();
        expect(parsePttParent([])).toBeNull();
        expect(isPttParentOn(parsePttParent({ enabled: true, room_id: "!p" }))).toBe(true);
        expect(isPttParentOn(parsePttParent({ enabled: true }))).toBe(false);
        expect(isPttParentOn(parsePttParent({ enabled: false, room_id: "!p" }))).toBe(false);
        expect(isPttParentOn(null)).toBe(false);
    });

    it("builds the PTT room exactly as the spec", () => {
        const opts = pttCreateRoomOptions("!parent:psst.pro");
        expect(stableJson(opts)).toBe(stableJson(JSON.parse(SPEC_CREATE_ROOM)));
        expect(stableJson(opts)).toBe(
            '{"creation_content":{"type":"eu.macet.psst.ptt"},"initial_state":[' +
                '{"content":{"allow":[{"room_id":"!parent:psst.pro","type":"m.room_membership"}],"join_rule":"restricted"},"state_key":"","type":"m.room.join_rules"},' +
                '{"content":{"history_visibility":"joined"},"state_key":"","type":"m.room.history_visibility"},' +
                '{"content":{"algorithm":"m.megolm.v1.aes-sha2"},"state_key":"","type":"m.room.encryption"},' +
                '{"content":{"parent":"!parent:psst.pro","version":1},"state_key":"","type":"eu.macet.psst.ptt_room"}],' +
                '"name":"Vysielačka","power_level_content_override":{"events":{"m.call.member":0,"org.matrix.msc3401.call.member":0},' +
                '"events_default":0,"invite":50,"state_default":50},"preset":"private_chat","visibility":"private"}',
        );
        // room v12 rejects the creator in `users`
        expect(opts.power_level_content_override).not.toHaveProperty("users");
    });

    it("encodes and decodes the PTT room's parent", () => {
        expect(stableJson(pttRoomContent("!parent:psst.pro"))).toBe('{"parent":"!parent:psst.pro","version":1}');
        expect(parsePttRoomParent({ parent: "!parent:psst.pro", version: 1 })).toBe("!parent:psst.pro");
        expect(parsePttRoomParent({ parent: 3 })).toBeNull();
    });

    it("encodes the floor events exactly", () => {
        expect(stableJson(pttFloorContent("take", 7))).toBe('{"action":"take","seq":7,"version":1}');
        expect(stableJson(pttFloorContent("release", 7))).toBe('{"action":"release","seq":7,"version":1}');
        expect(JSON.stringify(pttFloorContent("take", 7))).toBe('{"action":"take","seq":7,"version":1}');
    });

    it("decodes the floor events", () => {
        expect(parsePttFloor(JSON.parse('{"action":"take","seq":7,"version":1}'))).toEqual({ action: "take", seq: 7 });
        expect(parsePttFloor(JSON.parse('{"action":"release","seq":7,"version":1}'))).toEqual({
            action: "release",
            seq: 7,
        });
        expect(parsePttFloor({ action: "take", seq: 1.5 })).toBeNull();
        expect(parsePttFloor({ action: "take", seq: "1" })).toBeNull();
        expect(parsePttFloor({ action: "shout", seq: 1 })).toBeNull();
        expect(parsePttFloor({ action: "take" })).toBeNull();
        expect(parsePttFloor(undefined)).toBeNull();
    });

    it("builds the wake request", () => {
        expect(JSON.stringify(pttWakeBody("!ptt:psst.pro"))).toBe('{"room_id":"!ptt:psst.pro"}');
        expect(pttWakeUrl("https://chat.psst.pro")).toBe("https://chat.psst.pro/_psst/ptt/wake");
        expect(pttWakeUrl("https://chat.psst.pro/")).toBe("https://chat.psst.pro/_psst/ptt/wake");
    });
});
