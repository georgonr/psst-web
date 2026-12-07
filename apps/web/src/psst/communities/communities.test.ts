/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// PSST (R-2701): wire format checks with the JSON examples of the shared spec R-2701 v1 (part A).

import { describe, it, expect } from "vitest";

import {
    announcementsChildContent,
    childAction,
    communityCreateOptions,
    communityGroupJoinRuleContent,
    communityLink,
    communityOfRoom,
    communityStateContent,
    offersOpenToMembers,
    parseCommunityState,
    parseSpaceChild,
    powerLevelPlan,
    previewFromSummary,
    REMOVED_LINK_CONTENT,
    removalPlan,
    sortCommunityChildren,
    spaceChildContent,
    spaceParentContent,
    validateCommunityRequest,
    viaServerOf,
} from "./communities";
import { channelRoomCreateOptions, type PsstChannelCreationRequest } from "../rooms/channels";
import { stableJson } from "../test/stableJson";

describe("community state", () => {
    it("encodes the spec example", () => {
        const content = communityStateContent({ version: 1, announcementsRoomId: "!a:psst.pro" });
        expect(stableJson(content)).toBe('{"announcements":"!a:psst.pro","version":1}');
        expect(parseCommunityState(content)).toEqual({ version: 1, announcementsRoomId: "!a:psst.pro" });
    });

    it("rejects empty or broken state and ignores unknown keys", () => {
        expect(parseCommunityState({})).toBeNull();
        expect(parseCommunityState(null)).toBeNull();
        expect(parseCommunityState({ version: 0 })).toBeNull();
        expect(parseCommunityState({ version: 1, announcements: "#alias:psst.pro" })).toEqual({
            version: 1,
            announcementsRoomId: undefined,
        });
        expect(parseCommunityState({ version: 2, announcements: "!a", future: true })?.announcementsRoomId).toBe("!a");
    });
});

describe("community creation", () => {
    const request = {
        name: " Klub ",
        topic: "Popis",
        joinRule: "public" as const,
        creatorUserId: "@alice:psst.pro",
    };

    it("builds the createRoom body of the spec", () => {
        expect(stableJson(communityCreateOptions(request))).toBe(
            stableJson({
                creation_content: { type: "m.space" },
                name: "Klub",
                topic: "Popis",
                preset: "private_chat",
                visibility: "private",
                initial_state: [
                    { type: "m.room.join_rules", state_key: "", content: { join_rule: "public" } },
                    {
                        type: "m.room.history_visibility",
                        state_key: "",
                        content: { history_visibility: "shared" },
                    },
                ],
                power_level_content_override: {
                    events_default: 100,
                    state_default: 100,
                    invite: 0,
                    kick: 100,
                    ban: 100,
                    redact: 100,
                },
            }),
        );
    });

    it("uses knock, invite 100, no topic when empty, and the icon as m.room.avatar", () => {
        const options = communityCreateOptions({ ...request, topic: " ", joinRule: "knock" }, "mxc://psst.pro/icon");
        expect(options.topic).toBeUndefined();
        expect(options.initial_state?.[0].content).toEqual({ join_rule: "knock" });
        expect(options.initial_state?.[2]).toEqual({
            type: "m.room.avatar",
            state_key: "",
            content: { url: "mxc://psst.pro/icon" },
        });
        expect(options.power_level_content_override?.invite).toBe(100);
        // a space carries no messages: never m.room.encryption
        expect(options.initial_state?.some((e) => e.type === "m.room.encryption")).toBe(false);
    });

    // PSST (R-2701): live test on psst.pro (room version 12) — createRoom failed with HTTP 400 "Creator user … must not
    // appear in content.users" and left a half-created space behind.
    it("never lists the creator in the power level users", () => {
        for (const joinRule of ["public", "knock"] as const) {
            const options = communityCreateOptions({ ...request, joinRule });
            expect(options.power_level_content_override).not.toHaveProperty("users");
            expect(JSON.stringify(options)).not.toContain("@alice:psst.pro");
        }
    });

    it("requires a name", () => {
        expect(validateCommunityRequest({ ...request, name: "  " })).toEqual(["missing_name"]);
        expect(validateCommunityRequest(request)).toEqual([]);
    });

    it("restricts the announcements channel to the space", () => {
        const channel: PsstChannelCreationRequest = {
            name: "Oznámenia",
            topic: "",
            access: "invite_only",
            aliasLocalPart: "",
            creatorUserId: "@alice:psst.pro",
            communityRoomId: "!space:psst.pro",
        };
        const options = channelRoomCreateOptions(channel);
        const joinRules = options.initial_state?.find((e) => e.type === "m.room.join_rules");
        expect(stableJson(joinRules?.content)).toBe(
            '{"allow":[{"room_id":"!space:psst.pro","type":"m.room_membership"}],"join_rule":"restricted"}',
        );
        expect(options.initial_state?.some((e) => e.type === "m.room.encryption")).toBe(true);
        expect(options.power_level_content_override?.events_default).toBe(50);
        // a public channel in a community keeps `public`
        const pub = channelRoomCreateOptions({ ...channel, access: "public_link" });
        expect(pub.initial_state?.find((e) => e.type === "m.room.join_rules")?.content).toEqual({
            join_rule: "public",
        });
    });
});

describe("children and parents", () => {
    it("encodes the spec examples", () => {
        expect(stableJson(spaceChildContent({ via: ["psst.pro"] }))).toBe('{"via":["psst.pro"]}');
        expect(stableJson(announcementsChildContent(["psst.pro"]))).toBe(
            '{"order":"0","suggested":true,"via":["psst.pro"]}',
        );
        expect(stableJson(spaceParentContent(["psst.pro"]))).toBe('{"canonical":true,"via":["psst.pro"]}');
        expect(stableJson(REMOVED_LINK_CONTENT)).toBe("{}");
        expect(stableJson(communityGroupJoinRuleContent("!s:psst.pro", "members"))).toBe(
            '{"allow":[{"room_id":"!s:psst.pro","type":"m.room_membership"}],"join_rule":"restricted"}',
        );
        expect(stableJson(communityGroupJoinRuleContent("!s:psst.pro", "approval"))).toBe('{"join_rule":"knock"}');
    });

    it("parses children; removed children are gone", () => {
        expect(parseSpaceChild({})).toBeNull();
        expect(parseSpaceChild({ via: [] })).toBeNull();
        expect(parseSpaceChild({ via: ["psst.pro"], order: "0", suggested: true })).toEqual({
            via: ["psst.pro"],
            order: "0",
            suggested: true,
        });
    });

    it("offers 'open to community members' only for invite rooms the user may change", () => {
        expect(offersOpenToMembers("invite", true)).toBe(true);
        expect(offersOpenToMembers("invite", false)).toBe(false);
        expect(offersOpenToMembers("public", true)).toBe(false);
        expect(offersOpenToMembers("restricted", true)).toBe(false);
    });

    it("takes via from the user's own server", () => {
        expect(viaServerOf("@a:psst.pro")).toBe("psst.pro");
        expect(viaServerOf("@a")).toBe("psst.pro");
    });
});

describe("community links", () => {
    it("builds /c/ links like D111", () => {
        expect(communityLink("!AbC:psst.pro", ["psst.pro"])).toBe("https://psst.pro/c/!AbC:psst.pro?via=psst.pro");
        expect(communityLink("#klub:psst.pro", ["psst.pro"])).toBe("https://psst.pro/c/%23klub:psst.pro?via=psst.pro");
    });
});

describe("community screen", () => {
    it("picks the child button", () => {
        expect(childAction("join", "knock")).toBe("open");
        expect(childAction("knock", "knock")).toBe("pending");
        expect(childAction(undefined, "knock")).toBe("knock");
        expect(childAction("leave", "restricted")).toBe("join");
        expect(childAction(undefined, "public")).toBe("join");
    });

    it("sorts announcements first, then joined, then the rest (stable)", () => {
        const joined = new Set(["!b", "!d"]);
        const sorted = sortCommunityChildren(
            ["!a", "!b", "!c", "!d", "!ann"],
            (id) => id,
            (id) => joined.has(id),
            "!ann",
        );
        expect(sorted).toEqual(["!ann", "!b", "!d", "!a", "!c"]);
    });

    it("reads the preview from the room summary", () => {
        expect(
            previewFromSummary({
                room_id: "!s:psst.pro",
                room_type: "m.space",
                name: "Klub",
                topic: "O klube",
                num_joined_members: 12,
                join_rule: "knock",
                avatar_url: "mxc://psst.pro/x",
            }),
        ).toEqual({
            roomId: "!s:psst.pro",
            name: "Klub",
            topic: "O klube",
            avatarUrl: "mxc://psst.pro/x",
            memberCount: 12,
            joinRule: "knock",
            membership: undefined,
        });
        expect(previewFromSummary({ room_id: "!r:psst.pro", num_joined_members: 2 })).toBeNull();
        expect(previewFromSummary(undefined)).toBeNull();
    });

    it("finds the community of a room by child or canonical parent", () => {
        const spaces = [
            { spaceId: "!s1", childIds: ["!r1"] },
            { spaceId: "!s2", childIds: ["!r2", "!r1"] },
        ];
        expect(communityOfRoom("!r1", spaces, undefined)).toBe("!s1");
        expect(communityOfRoom("!r3", spaces, "!s2")).toBe("!s2");
        expect(communityOfRoom("!r3", spaces, "!unknown")).toBeUndefined();
    });
});

describe("administration", () => {
    it("plans power level changes by Matrix rules", () => {
        const rooms = [
            { roomId: "!space", mayChangePowerLevels: true, myLevel: 100, targetLevel: 0, joined: true },
            { roomId: "!ann", mayChangePowerLevels: true, myLevel: 100, targetLevel: 50, joined: true },
            { roomId: "!mod", mayChangePowerLevels: true, myLevel: 50, targetLevel: 0, joined: true },
            { roomId: "!same", mayChangePowerLevels: true, myLevel: 100, targetLevel: 100, joined: true },
            { roomId: "!left", mayChangePowerLevels: true, myLevel: 100, targetLevel: 0, joined: false },
        ];
        expect(powerLevelPlan(rooms, 100, false)).toEqual({ apply: ["!space", "!ann"], denied: ["!mod"] });
        // another admin (100) can't be demoted by a 100 — only by themselves
        const demote = [{ roomId: "!space", mayChangePowerLevels: true, myLevel: 100, targetLevel: 100, joined: true }];
        expect(powerLevelPlan(demote, 0, false)).toEqual({ apply: [], denied: ["!space"] });
        expect(powerLevelPlan(demote, 0, true)).toEqual({ apply: ["!space"], denied: [] });
    });

    it("plans the removal from a community", () => {
        expect(
            removalPlan([
                { roomId: "!a", membership: "join", canKick: true },
                { roomId: "!b", membership: "invite", canKick: true },
                { roomId: "!c", membership: "knock", canKick: false },
                { roomId: "!d", membership: "leave", canKick: true },
                { roomId: "!e", membership: undefined, canKick: true },
                { roomId: "!f", membership: "ban", canKick: true },
            ]),
        ).toEqual({ kick: ["!a", "!b"], failed: ["!c"] });
    });
});
