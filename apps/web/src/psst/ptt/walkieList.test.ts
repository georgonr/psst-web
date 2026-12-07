/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";

import {
    type DirectWalkieCandidate,
    findDirectWalkie,
    isListedWalkie,
    needsWalkieSetup,
    orderConnected,
    sortWalkies,
    type WalkieCandidate,
    type WalkieSortable,
} from "./walkieList";

const base: WalkieCandidate = { roomId: "!r", membership: "join", isPttRoom: false, pttEnabled: true, markerKind: null };

describe("which rooms the Walkie-talkie tab lists", () => {
    it("lists joined rooms with the walkie-talkie on, marker or not", () => {
        expect(isListedWalkie(base)).toBe(true);
        expect(isListedWalkie({ ...base, markerKind: "group" })).toBe(true);
    });

    it("does not list joined rooms with it off, even with the marker", () => {
        expect(isListedWalkie({ ...base, pttEnabled: false })).toBe(false);
        expect(isListedWalkie({ ...base, pttEnabled: false, markerKind: "direct" })).toBe(false);
    });

    it("never lists the hidden PTT rooms", () => {
        expect(isListedWalkie({ ...base, isPttRoom: true })).toBe(false);
        expect(isListedWalkie({ ...base, isPttRoom: true, membership: "invite", markerKind: "group" })).toBe(false);
    });

    it("lists invites only to rooms with the marker", () => {
        expect(isListedWalkie({ ...base, membership: "invite", pttEnabled: false, markerKind: "direct" })).toBe(true);
        expect(isListedWalkie({ ...base, membership: "invite", pttEnabled: true, markerKind: null })).toBe(false);
    });

    it("never lists left / banned / knocked rooms", () => {
        for (const membership of ["leave", "ban", "knock"]) {
            expect(isListedWalkie({ ...base, membership, markerKind: "group" })).toBe(false);
        }
    });

    it("the marker without the walkie-talkie means finish setup", () => {
        expect(needsWalkieSetup({ ...base, pttEnabled: false, markerKind: "group" })).toBe(true);
        expect(needsWalkieSetup({ ...base, pttEnabled: true, markerKind: "group" })).toBe(false);
        expect(needsWalkieSetup({ ...base, pttEnabled: false, markerKind: null })).toBe(false);
        // PSST (R-2701-UX QA): turned off by an admin ({"enabled":false}) is not "finish setup" (no silent re-enable)
        expect(needsWalkieSetup({ ...base, pttEnabled: false, pttSet: true, markerKind: "group" })).toBe(false);
        expect(needsWalkieSetup({ ...base, pttEnabled: false, pttSet: false, markerKind: "direct" })).toBe(true);
        expect(needsWalkieSetup({ ...base, membership: "invite", pttEnabled: false, markerKind: "group" })).toBe(
            false,
        );
    });
});

describe("the order of the Walkie-talkie tab", () => {
    const row = (roomId: string, patch: Partial<WalkieSortable> = {}): WalkieSortable => ({
        roomId,
        name: roomId,
        meConnected: false,
        connectedCount: 0,
        lastActivityTs: 0,
        ...patch,
    });

    it("connected first, then anyone connected, then last activity", () => {
        const rows = [
            row("!old", { lastActivityTs: 10 }),
            row("!busy", { connectedCount: 2, lastActivityTs: 1 }),
            row("!new", { lastActivityTs: 50 }),
            row("!mine", { meConnected: true, connectedCount: 1, lastActivityTs: 0 }),
            row("!invite", { invite: true, lastActivityTs: 100 }),
        ];
        expect(sortWalkies(rows).map((r) => r.roomId)).toEqual(["!mine", "!busy", "!new", "!old", "!invite"]);
    });

    it("ties break by name, then room ID, and the input is not mutated", () => {
        const rows = [row("!b", { name: "Beta" }), row("!a2", { name: "Alfa" }), row("!a1", { name: "Alfa" })];
        expect(sortWalkies(rows).map((r) => r.roomId)).toEqual(["!a1", "!a2", "!b"]);
        expect(rows.map((r) => r.roomId)).toEqual(["!b", "!a2", "!a1"]);
    });
});

describe("reusing the 1:1 walkie-talkie", () => {
    const room = (roomId: string, patch: Partial<DirectWalkieCandidate> = {}): DirectWalkieCandidate => ({
        roomId,
        membership: "join",
        markerKind: "direct",
        others: [{ userId: "@ben:psst.pro", membership: "join" }],
        ...patch,
    });

    it("reuses a joined or invited direct walkie-talkie with only that user", () => {
        expect(findDirectWalkie([room("!d")], "@ben:psst.pro")).toBe("!d");
        expect(findDirectWalkie([room("!d", { membership: "invite" })], "@ben:psst.pro")).toBe("!d");
        expect(
            findDirectWalkie([room("!d", { others: [{ userId: "@ben:psst.pro", membership: "invite" }] })], "@ben:psst.pro"),
        ).toBe("!d");
    });

    it("ignores rooms of other kinds, other people, more people, or that I left", () => {
        expect(findDirectWalkie([room("!g", { markerKind: "group" })], "@ben:psst.pro")).toBeNull();
        expect(findDirectWalkie([room("!n", { markerKind: null })], "@ben:psst.pro")).toBeNull();
        expect(findDirectWalkie([room("!d")], "@ana:psst.pro")).toBeNull();
        expect(
            findDirectWalkie(
                [
                    room("!d", {
                        others: [
                            { userId: "@ben:psst.pro", membership: "join" },
                            { userId: "@cyril:psst.pro", membership: "invite" },
                        ],
                    }),
                ],
                "@ben:psst.pro",
            ),
        ).toBeNull();
        expect(findDirectWalkie([room("!d", { membership: "leave" })], "@ben:psst.pro")).toBeNull();
        expect(
            findDirectWalkie([room("!d", { others: [{ userId: "@ben:psst.pro", membership: "leave" }] })], "@ben:psst.pro"),
        ).toBeNull();
    });

    it("counts only joined / invited others (someone who left does not matter)", () => {
        expect(
            findDirectWalkie(
                [
                    room("!d", {
                        others: [
                            { userId: "@ben:psst.pro", membership: "join" },
                            { userId: "@cyril:psst.pro", membership: "leave" },
                        ],
                    }),
                ],
                "@ben:psst.pro",
            ),
        ).toBe("!d");
    });

    it("takes the first match", () => {
        expect(findDirectWalkie([room("!x", { markerKind: "group" }), room("!d1"), room("!d2")], "@ben:psst.pro")).toBe(
            "!d1",
        );
    });
});

describe("connected people", () => {
    it("puts the speaker first and drops duplicates (several devices)", () => {
        expect(orderConnected(["@a", "@b", "@a", "@c"], "@c")).toEqual(["@c", "@a", "@b"]);
        expect(orderConnected(["@a", "@b"], null)).toEqual(["@a", "@b"]);
        expect(orderConnected(["@a"], "@z")).toEqual(["@a"]);
    });
});
