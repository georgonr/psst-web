/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";

import { stableJson } from "../test/stableJson";
import {
    parseWalkieMarker,
    PSST_WALKIE_STATE_TYPE,
    walkieCommunityCreateOptions,
    walkieDirectCreateOptions,
    walkieGroupCreateOptions,
    walkieMarkerContent,
    walkieSpaceChildContent,
} from "./walkieCodec";

const ENC = `{"type":"m.room.encryption","state_key":"","content":{"algorithm":"m.megolm.v1.aes-sha2"}}`;

/** The exact createRoom bodies of the spec (r2701ux-spec.md A0.3), placeholders filled in. */
const SPEC_DIRECT = `{"preset":"trusted_private_chat","is_direct":true,"invite":["@ben:psst.pro"],"visibility":"private",
 "initial_state":[{"type":"m.room.encryption","state_key":"","content":{"algorithm":"m.megolm.v1.aes-sha2"}},
                  {"type":"eu.macet.psst.walkie","state_key":"","content":{"kind":"direct","version":1}}]}`;
const SPEC_GROUP = `{"preset":"private_chat","name":"Vysielačka","invite":["@ben:psst.pro","@cyril:psst.pro"],"visibility":"private",
 "initial_state":[${ENC},{"type":"eu.macet.psst.walkie","state_key":"","content":{"kind":"group","version":1}}]}`;
const SPEC_COMMUNITY = `{"name":"Hasiči","visibility":"private","initial_state":[${ENC},
 {"type":"eu.macet.psst.walkie","state_key":"","content":{"kind":"community","version":1}},
 {"type":"m.room.join_rules","state_key":"","content":{"allow":[{"room_id":"!space:psst.pro","type":"m.room_membership"}],"join_rule":"restricted"}},
 {"type":"m.space.parent","state_key":"!space:psst.pro","content":{"canonical":true,"via":["psst.pro"]}}]}`;

describe("walkie-room marker", () => {
    it("uses the spec's state type", () => {
        expect(PSST_WALKIE_STATE_TYPE).toBe("eu.macet.psst.walkie");
    });

    it("encodes the marker exactly (compact, sorted keys)", () => {
        expect(stableJson(walkieMarkerContent("direct"))).toBe('{"kind":"direct","version":1}');
        expect(stableJson(walkieMarkerContent("group"))).toBe('{"kind":"group","version":1}');
        expect(stableJson(walkieMarkerContent("community"))).toBe('{"kind":"community","version":1}');
    });

    it("decodes the marker and rejects anything else", () => {
        expect(parseWalkieMarker(JSON.parse('{"kind":"direct","version":1}'))).toEqual({ kind: "direct", version: 1 });
        expect(parseWalkieMarker({ kind: "community" })).toEqual({ kind: "community", version: 1 });
        expect(parseWalkieMarker({ kind: "group", version: 2 })).toEqual({ kind: "group", version: 2 });
        expect(parseWalkieMarker({ kind: "radio", version: 1 })).toBeNull();
        expect(parseWalkieMarker({ version: 1 })).toBeNull();
        expect(parseWalkieMarker({})).toBeNull();
        expect(parseWalkieMarker(null)).toBeNull();
        expect(parseWalkieMarker([])).toBeNull();
        expect(parseWalkieMarker("direct")).toBeNull();
    });
});

describe("walkie-talkie createRoom bodies", () => {
    it("direct (1:1) is exactly the spec body", () => {
        expect(stableJson(walkieDirectCreateOptions("@ben:psst.pro"))).toBe(stableJson(JSON.parse(SPEC_DIRECT)));
    });

    it("group is exactly the spec body (name trimmed)", () => {
        expect(stableJson(walkieGroupCreateOptions("  Vysielačka ", ["@ben:psst.pro", "@cyril:psst.pro"]))).toBe(
            stableJson(JSON.parse(SPEC_GROUP)),
        );
    });

    it("community is exactly the spec body", () => {
        expect(stableJson(walkieCommunityCreateOptions("Hasiči", "!space:psst.pro", ["psst.pro"]))).toBe(
            stableJson(JSON.parse(SPEC_COMMUNITY)),
        );
    });

    it("the marker sits in initial_state right after the encryption", () => {
        const body = walkieGroupCreateOptions("X", []);
        expect(body.initial_state!.map((e) => e.type)).toEqual(["m.room.encryption", "eu.macet.psst.walkie"]);
    });

    it("the community child is {\"via\":[…]}", () => {
        expect(stableJson(walkieSpaceChildContent(["psst.pro"]))).toBe('{"via":["psst.pro"]}');
    });

    it("does not share arrays with the caller", () => {
        const invite = ["@a:psst.pro"];
        const body = walkieGroupCreateOptions("X", invite);
        invite.push("@b:psst.pro");
        expect(body.invite).toEqual(["@a:psst.pro"]);
    });
});
