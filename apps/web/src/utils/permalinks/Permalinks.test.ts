/*
Copyright 2024 New Vector Ltd.
Copyright 2019-2022 The Matrix.org Foundation C.I.C.
Copyright 2018 New Vector Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { vi, describe, it, expect, afterAll, afterEach, beforeEach } from "vitest";
import { getMockClientWithEventEmitter } from "test-utils/client";

import { type EventEmitter } from "node:events";
import { Room, RoomMember, EventType, MatrixEvent } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { MatrixClientPeg } from "../../MatrixClientPeg";
import { PermalinkParts } from "./PermalinkConstructor";
import {
    getPrimaryPermalinkEntity,
    isPermalinkHost,
    makeGenericPermalink,
    makeRoomPermalink,
    makeUserPermalink,
    parsePermalink,
    RoomPermalinkCreator,
    tryTransformEntityToPermalink,
    tryTransformPermalinkToLocalHref,
} from "./Permalinks";
import { type IConfigOptions } from "../../IConfigOptions";
import SdkConfig from "../../SdkConfig";

describe("Permalinks", function () {
    const userId = "@test:example.com";
    const mockClient = getMockClientWithEventEmitter({
        getUserId: vi.fn().mockReturnValue(userId),
        getRoom: vi.fn(),
    });
    mockClient.credentials = { userId };

    const makeMemberWithPL = (roomId: Room["roomId"], userId: string, powerLevel: number): RoomMember => {
        const member = new RoomMember(roomId, userId);
        member.powerLevel = powerLevel;
        return member;
    };

    function mockRoom(
        roomId: Room["roomId"],
        members: RoomMember[],
        serverACLContent?: { deny?: string[]; allow?: string[] },
    ): Room {
        members.forEach((m) => (m.membership = KnownMembership.Join));
        const powerLevelsUsers = members.reduce<Record<string, number>>((pl, member) => {
            if (Number.isFinite(member.powerLevel)) {
                pl[member.userId] = member.powerLevel;
            }
            return pl;
        }, {});

        const room = new Room(roomId, mockClient, userId);

        const powerLevels = new MatrixEvent({
            type: EventType.RoomPowerLevels,
            room_id: roomId,
            state_key: "",
            content: {
                users: powerLevelsUsers,
                users_default: 0,
            },
        });
        const serverACL = serverACLContent
            ? new MatrixEvent({
                  type: EventType.RoomServerAcl,
                  room_id: roomId,
                  state_key: "",
                  content: serverACLContent,
              })
            : undefined;
        const stateEvents = serverACL ? [powerLevels, serverACL] : [powerLevels];
        room.currentState.setStateEvents(stateEvents);

        vi.spyOn(room, "getCanonicalAlias").mockReturnValue(null);
        vi.spyOn(room, "getJoinedMembers").mockReturnValue(members);
        vi.spyOn(room, "getMember").mockImplementation((userId) => members.find((m) => m.userId === userId) || null);

        return room;
    }
    beforeEach(function () {
        vi.clearAllMocks();
    });

    afterAll(() => {
        vi.spyOn(MatrixClientPeg, "get").mockRestore();
    });

    it("should not clean up listeners even if start was called multiple times", () => {
        const room = mockRoom("!fake:example.org", []);
        const getListenerCount = (emitter: EventEmitter) =>
            emitter
                .eventNames()
                .map((e) => emitter.listenerCount(e))
                .reduce((a, b) => a + b, 0);
        const listenerCountBefore = getListenerCount(room.currentState);

        const creator = new RoomPermalinkCreator(room);
        creator.start();
        creator.start();
        creator.start();
        creator.start();
        expect(getListenerCount(room.currentState)).toBeGreaterThan(listenerCountBefore);

        creator.stop();
        expect(getListenerCount(room.currentState)).toBe(listenerCountBefore);
    });

    it("should pick no candidate servers when the room has no members", function () {
        const room = mockRoom("!fake:example.org", []);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(0);
    });

    it("should gracefully handle invalid MXIDs", () => {
        const roomId = "!fake:example.org";
        const alice50 = makeMemberWithPL(roomId, "@alice:pl-50:org", 50);
        const room = mockRoom(roomId, [alice50]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
    });

    it("should pick a candidate server for the highest power level user in the room", function () {
        const roomId = "!fake:example.org";
        const alice50 = makeMemberWithPL(roomId, "@alice:pl_50", 50);
        const alice75 = makeMemberWithPL(roomId, "@alice:pl_75", 75);
        const alice95 = makeMemberWithPL(roomId, "@alice:pl_95", 95);
        const room = mockRoom("!fake:example.org", [alice50, alice75, alice95]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(3);
        expect(creator.serverCandidates![0]).toBe("pl_95");
        // we don't check the 2nd and 3rd servers because that is done by the next test
    });

    it("should change candidate server when highest power level user leaves the room", function () {
        const roomId = "!fake:example.org";
        const member95 = makeMemberWithPL(roomId, "@alice:pl_95", 95);

        const room = mockRoom(roomId, [
            makeMemberWithPL(roomId, "@alice:pl_50", 50),
            makeMemberWithPL(roomId, "@alice:pl_75", 75),
            member95,
        ]);
        const creator = new RoomPermalinkCreator(room, null);
        creator.load();
        expect(creator.serverCandidates![0]).toBe("pl_95");
        member95.membership = KnownMembership.Leave;
        // @ts-ignore illegal private property
        creator.onRoomStateUpdate();
        expect(creator.serverCandidates![0]).toBe("pl_75");
        member95.membership = KnownMembership.Join;
        // @ts-ignore illegal private property
        creator.onRoomStateUpdate();
        expect(creator.serverCandidates![0]).toBe("pl_95");
    });

    it("should pick candidate servers based on user population", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [
            makeMemberWithPL(roomId, "@alice:first", 0),
            makeMemberWithPL(roomId, "@bob:first", 0),
            makeMemberWithPL(roomId, "@charlie:first", 0),
            makeMemberWithPL(roomId, "@alice:second", 0),
            makeMemberWithPL(roomId, "@bob:second", 0),
            makeMemberWithPL(roomId, "@charlie:third", 0),
        ]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(3);
        expect(creator.serverCandidates![0]).toBe("first");
        expect(creator.serverCandidates![1]).toBe("second");
        expect(creator.serverCandidates![2]).toBe("third");
    });

    it("should pick prefer candidate servers with higher power levels", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [
            makeMemberWithPL(roomId, "@alice:first", 100),
            makeMemberWithPL(roomId, "@alice:second", 0),
            makeMemberWithPL(roomId, "@bob:second", 0),
            makeMemberWithPL(roomId, "@charlie:third", 0),
        ]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates!.length).toBe(3);
        expect(creator.serverCandidates![0]).toBe("first");
        expect(creator.serverCandidates![1]).toBe("second");
        expect(creator.serverCandidates![2]).toBe("third");
    });

    it("should pick a maximum of 3 candidate servers", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [
            makeMemberWithPL(roomId, "@alice:alpha", 100),
            makeMemberWithPL(roomId, "@alice:bravo", 0),
            makeMemberWithPL(roomId, "@alice:charlie", 0),
            makeMemberWithPL(roomId, "@alice:delta", 0),
            makeMemberWithPL(roomId, "@alice:echo", 0),
        ]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(3);
    });

    it("should not consider IPv4 hosts", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [makeMemberWithPL(roomId, "@alice:127.0.0.1", 100)]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(0);
    });

    it("should not consider IPv6 hosts", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [makeMemberWithPL(roomId, "@alice:[::1]", 100)]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(0);
    });

    it("should not consider IPv4 hostnames with ports", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [makeMemberWithPL(roomId, "@alice:127.0.0.1:8448", 100)]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(0);
    });

    it("should not consider IPv6 hostnames with ports", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [makeMemberWithPL(roomId, "@alice:[::1]:8448", 100)]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(0);
    });

    it("should work with hostnames with ports", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [makeMemberWithPL(roomId, "@alice:example.org:8448", 100)]);

        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(1);
        expect(creator.serverCandidates![0]).toBe("example.org:8448");
    });

    it("should not consider servers explicitly denied by ACLs", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(
            roomId,
            [
                makeMemberWithPL(roomId, "@alice:evilcorp.com", 100),
                makeMemberWithPL(roomId, "@bob:chat.evilcorp.com", 0),
            ],
            {
                deny: ["evilcorp.com", "*.evilcorp.com"],
                allow: ["*"],
            },
        );
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(0);
    });

    it("should not consider servers not allowed by ACLs", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(
            roomId,
            [
                makeMemberWithPL(roomId, "@alice:evilcorp.com", 100),
                makeMemberWithPL(roomId, "@bob:chat.evilcorp.com", 0),
            ],
            {
                deny: [],
                allow: [], // implies "ban everyone"
            },
        );
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(0);
    });

    it("should consider servers not explicitly banned by ACLs", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(
            roomId,
            [
                makeMemberWithPL(roomId, "@alice:evilcorp.com", 100),
                makeMemberWithPL(roomId, "@bob:chat.evilcorp.com", 0),
            ],
            {
                deny: ["*.evilcorp.com"], // evilcorp.com is still good though
                allow: ["*"],
            },
        );
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(1);
        expect(creator.serverCandidates![0]).toEqual("evilcorp.com");
    });

    it("should consider servers not disallowed by ACLs", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(
            "!fake:example.org",
            [
                makeMemberWithPL(roomId, "@alice:evilcorp.com", 100),
                makeMemberWithPL(roomId, "@bob:chat.evilcorp.com", 0),
            ],
            {
                deny: [],
                allow: ["evilcorp.com"], // implies "ban everyone else"
            },
        );
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(1);
        expect(creator.serverCandidates![0]).toEqual("evilcorp.com");
    });

    it("should handle when ACL allow is not an array", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [makeMemberWithPL(roomId, "@alice:goodcorp.com", 100)], {
            deny: ["*.evilcorp.com"],
            allow: "not-an-array" as any, // Test malformed data
        });
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        // Should fall back to default behavior (no allowed servers list = allow none)
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(0);
    });

    it("should handle when ACL deny is not an array", function () {
        const roomId = "!fake:example.org";
        const room = mockRoom(roomId, [makeMemberWithPL(roomId, "@alice:goodcorp.com", 100)], {
            deny: "not-an-array" as any, // Test malformed data
            allow: ["*"],
        });
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        // Should not crash and still allow the server
        expect(creator.serverCandidates).toBeTruthy();
        expect(creator.serverCandidates!.length).toBe(1);
        expect(creator.serverCandidates![0]).toEqual("goodcorp.com");
    });

    it("should generate an event permalink for room IDs with no candidate servers", function () {
        const room = mockRoom("!somewhere:example.org", []);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        const result = creator.forEvent("$something:example.com");
        expect(result).toBe("https://matrix.to/#/!somewhere:example.org/$something:example.com");
    });

    it("should generate an event permalink for room IDs with some candidate servers", function () {
        const roomId = "!somewhere:example.org";
        const room = mockRoom(roomId, [
            makeMemberWithPL(roomId, "@alice:first", 100),
            makeMemberWithPL(roomId, "@bob:second", 0),
        ]);
        const creator = new RoomPermalinkCreator(room);
        creator.load();
        const result = creator.forEvent("$something:example.com");
        expect(result).toBe("https://matrix.to/#/!somewhere:example.org/$something:example.com?via=first&via=second");
    });

    it("should generate a room permalink for room IDs with some candidate servers", function () {
        mockClient.getRoom.mockImplementation((roomId?: string) => {
            return mockRoom(roomId!, [
                makeMemberWithPL(roomId!, "@alice:first", 100),
                makeMemberWithPL(roomId!, "@bob:second", 0),
            ]);
        });
        const result = makeRoomPermalink(mockClient, "!somewhere:example.org");
        expect(result).toBe("https://matrix.to/#/!somewhere:example.org?via=first&via=second");
    });

    it("should generate a room permalink for room aliases with no candidate servers", function () {
        mockClient.getRoom.mockReturnValue(null);
        const result = makeRoomPermalink(mockClient, "#somewhere:example.org");
        expect(result).toBe("https://matrix.to/#/#somewhere:example.org");
    });

    it("should generate a room permalink for room aliases without candidate servers", function () {
        mockClient.getRoom.mockImplementation((roomId?: string) => {
            return mockRoom(roomId!, [
                makeMemberWithPL(roomId!, "@alice:first", 100),
                makeMemberWithPL(roomId!, "@bob:second", 0),
            ]);
        });
        const result = makeRoomPermalink(mockClient, "#somewhere:example.org");
        expect(result).toBe("https://matrix.to/#/#somewhere:example.org");
    });

    it("should generate a user permalink", function () {
        const result = makeUserPermalink("@someone:example.org");
        expect(result).toBe("https://matrix.to/#/@someone:example.org");
    });

    it("should use permalink_prefix for permalinks", function () {
        const sdkConfigGet = SdkConfig.get;
        vi.spyOn(SdkConfig, "get").mockImplementation((key: keyof IConfigOptions, altCaseName?: string) => {
            if (key === "permalink_prefix") {
                return "https://element.fs.tld";
            } else return sdkConfigGet(key, altCaseName);
        });
        const result = makeUserPermalink("@someone:example.org");
        expect(result).toBe("https://element.fs.tld/#/user/@someone:example.org");
    });

    describe("parsePermalink", () => {
        it("should correctly parse room permalinks with a via argument", () => {
            const result = parsePermalink("https://matrix.to/#/!room_id:server?via=some.org");
            expect(result?.roomIdOrAlias).toBe("!room_id:server");
            expect(result?.viaServers).toEqual(["some.org"]);
        });

        it("should correctly parse room permalink via arguments", () => {
            const result = parsePermalink("https://matrix.to/#/!room_id:server?via=foo.bar&via=bar.foo");
            expect(result?.roomIdOrAlias).toBe("!room_id:server");
            expect(result?.viaServers).toEqual(["foo.bar", "bar.foo"]);
        });

        it("should correctly parse event permalink via arguments", () => {
            const result = parsePermalink(
                "https://matrix.to/#/!room_id:server/$event_id/some_thing_here/foobar?via=m1.org&via=m2.org",
            );
            expect(result?.eventId).toBe("$event_id/some_thing_here/foobar");
            expect(result?.roomIdOrAlias).toBe("!room_id:server");
            expect(result?.viaServers).toEqual(["m1.org", "m2.org"]);
        });

        it("should correctly parse permalinks with http protocol", () => {
            expect(parsePermalink("http://matrix.to/#/@user:example.com")).toEqual(
                new PermalinkParts(null, null, "@user:example.com", null),
            );
        });

        it("should correctly parse permalinks without protocol", () => {
            expect(parsePermalink("matrix.to/#/@user:example.com")).toEqual(
                new PermalinkParts(null, null, "@user:example.com", null),
            );
        });
    });
    describe("PSST (D111): permalink_prefix https://psst.pro", () => {
        let restore: () => void = () => {};
        beforeEach(() => {
            const sdkConfigGet = SdkConfig.get;
            const spy = vi
                .spyOn(SdkConfig, "get")
                .mockImplementation((key: keyof IConfigOptions, altCaseName?: string) => {
                    if (key === "permalink_prefix") {
                        return "https://psst.pro";
                    } else return sdkConfigGet(key, altCaseName);
                });
            restore = () => spy.mockRestore();
        });
        afterEach(() => restore());

        it("generates psst.pro user, room, event and pill links", () => {
            mockClient.getRoom.mockReturnValue(null);
            expect(makeUserPermalink("@alice:psst.pro")).toBe("https://psst.pro/u/@alice:psst.pro");
            expect(makeUserPermalink("@alice:psst.pro", true)).toBe("https://psst.pro/u/@alice:psst.pro");
            expect(makeGenericPermalink("@alice:psst.pro", true)).toBe("https://psst.pro/u/@alice:psst.pro");
            expect(makeGenericPermalink("#general:psst.pro", true)).toBe("https://psst.pro/r/%23general:psst.pro");
            expect(makeRoomPermalink(mockClient, "#general:psst.pro")).toBe("https://psst.pro/r/%23general:psst.pro");
            expect(makeRoomPermalink(mockClient, "!AbCd:psst.pro")).toBe("https://psst.pro/r/!AbCd:psst.pro");
        });

        it("RoomPermalinkCreator generates psst.pro links with via for room IDs", () => {
            const room = mockRoom("!AbCd:psst.pro", [
                makeMemberWithPL("!AbCd:psst.pro", "@alice:psst.pro", 100),
                makeMemberWithPL("!AbCd:psst.pro", "@bob:other.org", 0),
            ]);
            const creator = new RoomPermalinkCreator(room, null, false);
            creator.load();
            expect(creator.forRoom()).toBe("https://psst.pro/r/!AbCd:psst.pro?via=psst.pro&via=other.org");
            expect(creator.forShareableRoom()).toBe("https://psst.pro/r/!AbCd:psst.pro?via=psst.pro&via=other.org");
            expect(creator.forEvent("$evtId")).toBe(
                "https://psst.pro/r/!AbCd:psst.pro/$evtId?via=psst.pro&via=other.org",
            );
        });

        it("turns matrix: URIs into psst.pro links, never matrix.to", () => {
            expect(tryTransformEntityToPermalink(mockClient, "matrix:u/alice:psst.pro")).toBe(
                "https://psst.pro/u/@alice:psst.pro",
            );
            expect(tryTransformEntityToPermalink(mockClient, "matrix:r/general:psst.pro")).toBe(
                "https://psst.pro/r/%23general:psst.pro",
            );
            expect(tryTransformEntityToPermalink(mockClient, "matrix:roomid/AbCd:psst.pro/e/evt")).toBe(
                "https://psst.pro/r/!AbCd:psst.pro/$evt",
            );
            expect(tryTransformEntityToPermalink(mockClient, "@alice:psst.pro")).toBe(
                "https://psst.pro/u/@alice:psst.pro",
            );
        });

        it("still parses matrix.to, matrix: and old app.psst.pro links", () => {
            expect(parsePermalink("https://matrix.to/#/@alice:psst.pro")).toEqual(
                PermalinkParts.forUser("@alice:psst.pro"),
            );
            expect(parsePermalink("https://matrix.to/#/!AbCd:psst.pro/$evt?via=psst.pro")).toEqual(
                PermalinkParts.forEvent("!AbCd:psst.pro", "$evt", ["psst.pro"]),
            );
            expect(parsePermalink("matrix:u/alice:psst.pro")).toEqual(PermalinkParts.forUser("@alice:psst.pro"));
            expect(parsePermalink("https://app.psst.pro/#/room/#general:psst.pro")).toEqual(
                PermalinkParts.forEvent("#general:psst.pro", "", []),
            );
            expect(parsePermalink("https://app.psst.pro/#/user/@alice:psst.pro")).toEqual(
                PermalinkParts.forUser("@alice:psst.pro"),
            );
        });

        it("psst.pro pages that are not user/room links are not permalinks", () => {
            expect(parsePermalink("https://psst.pro/privacy")).toBeNull();
        });
    });

    describe("PSST (D111): psst.pro links are handled with any permalink_prefix", () => {
        it.each([
            ["https://psst.pro/u/@alice:psst.pro", PermalinkParts.forUser("@alice:psst.pro")],
            ["https://www.psst.pro/u/@alice:psst.pro", PermalinkParts.forUser("@alice:psst.pro")],
            ["https://psst.pro/r/%23general:psst.pro", PermalinkParts.forRoom("#general:psst.pro", [])],
            ["https://psst.pro/r/#general:psst.pro", PermalinkParts.forRoom("#general:psst.pro", [])],
            ["https://psst.pro/r/#general:psst.pro/$evt", PermalinkParts.forEvent("#general:psst.pro", "$evt", [])],
            [
                "https://psst.pro/r/!AbCd:psst.pro/$evt?via=psst.pro",
                PermalinkParts.forEvent("!AbCd:psst.pro", "$evt", ["psst.pro"]),
            ],
        ])("parsePermalink(%s)", (url, parts) => {
            expect(parsePermalink(url)).toEqual(parts);
        });

        it.each([
            ["https://psst.pro/u/@alice:psst.pro", "#/user/@alice:psst.pro"],
            ["https://psst.pro/r/%23general:psst.pro", "#/room/#general:psst.pro"],
            ["https://psst.pro/r/#general:psst.pro", "#/room/#general:psst.pro"],
            ["https://psst.pro/r/!AbCd:psst.pro/$evt?via=psst.pro", "#/room/!AbCd:psst.pro/$evt?via=psst.pro"],
            ["https://matrix.to/#/@alice:psst.pro", "#/user/@alice:psst.pro"],
            ["https://app.psst.pro/#/room/#general:psst.pro", "#/room/#general:psst.pro"],
            ["https://psst.pro/privacy", "https://psst.pro/privacy"],
        ])("tryTransformPermalinkToLocalHref(%s)", (url, local) => {
            expect(tryTransformPermalinkToLocalHref(url)).toBe(local);
        });

        it("getPrimaryPermalinkEntity", () => {
            expect(getPrimaryPermalinkEntity("https://psst.pro/u/@alice:psst.pro")).toBe("@alice:psst.pro");
            expect(getPrimaryPermalinkEntity("https://psst.pro/r/%23general:psst.pro")).toBe("#general:psst.pro");
            expect(getPrimaryPermalinkEntity("https://app.psst.pro/#/user/@alice:psst.pro")).toBe("@alice:psst.pro");
        });

        it("isPermalinkHost", () => {
            expect(isPermalinkHost("psst.pro")).toBe(true);
            expect(isPermalinkHost("www.psst.pro")).toBe(true);
            expect(isPermalinkHost("app.psst.pro")).toBe(true);
            expect(isPermalinkHost("matrix.to")).toBe(true);
            expect(isPermalinkHost("example.org")).toBe(false);
        });
    });
});
