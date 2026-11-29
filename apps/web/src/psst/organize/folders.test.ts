/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Rule and codec checks copied from psst iOS Components/PsstOrganize/Tests/PsstOrganizeTests/FolderTests.swift

import { describe, it, expect } from "vitest";

import {
    decodeFolderSet,
    deleteFolder,
    emptyFolder,
    encodeFolderSet,
    finalizedFolder,
    folderContains,
    folderTitle,
    isFolderSetReadOnly,
    isFolderValid,
    moveFolder,
    PSST_FOLDERS_MAX,
    pruneFolders,
    type PsstChatInfo,
    type PsstFolder,
    toggleExcluded,
    toggleIncluded,
    upsertFolder,
} from "./folders";
import { stableJson } from "../test/stableJson";

const chat = (id: string, kind: PsstChatInfo["kind"], extra: Partial<PsstChatInfo> = {}): PsstChatInfo => ({
    id,
    kind,
    isUnread: false,
    isMuted: false,
    isJoined: true,
    ...extra,
});
const folder = (extra: Partial<PsstFolder>): PsstFolder => ({ ...emptyFolder("f"), name: "F", ...extra });

const dm = chat("!dm:x", "direct");
const dmUnread = chat("!dm2:x", "direct", { isUnread: true });
const group = chat("!g:x", "group", { isUnread: true });
const mutedGroup = chat("!g2:x", "group", { isMuted: true });
const channel = chat("!c:x", "channel");
const saved = chat("!s:x", "saved");
const invite = chat("!i:x", "group", { isJoined: false });
const all = [dm, dmUnread, group, mutedGroup, channel, saved, invite];
const ids = (f: PsstFolder): string[] => all.filter((c) => folderContains(f, c)).map((c) => c.id);

describe("folder rules", () => {
    it("applies type rules", () => {
        expect(ids(folder({ includeDirect: true }))).toEqual(["!dm:x", "!dm2:x"]);
        expect(ids(folder({ includeGroups: true }))).toEqual(["!g:x", "!g2:x"]);
        expect(ids(folder({ includeChannels: true }))).toEqual(["!c:x"]);
    });

    it("shows Saved only explicitly and never invites", () => {
        const everything = folder({ includeDirect: true, includeGroups: true, includeChannels: true });
        expect(folderContains(everything, saved)).toBe(false);
        expect(folderContains(everything, invite)).toBe(false);
        expect(folderContains(folder({ includedRoomIds: ["!s:x"] }), saved)).toBe(true);
        expect(folderContains(folder({ includedRoomIds: ["!i:x"] }), invite)).toBe(false);
    });

    it("lets explicit include and exclude win", () => {
        const work = folder({ includedRoomIds: ["!dm2:x"], includeGroups: true, excludedRoomIds: ["!g2:x"] });
        expect(ids(work)).toEqual(["!dm2:x", "!g:x"]);
        expect(ids(folder({ includedRoomIds: ["!dm:x"], excludedRoomIds: ["!dm:x"] }))).toEqual([]);
    });

    it("applies exclude read / muted to all candidates", () => {
        expect(ids(folder({ includedRoomIds: ["!dm:x"], includeGroups: true, excludeRead: true }))).toEqual(["!g:x"]);
        expect(ids(folder({ includeGroups: true, excludeMuted: true }))).toEqual(["!g:x"]);
    });

    it("checks validity and titles", () => {
        expect(isFolderValid(folder({ name: "  ", includeDirect: true }))).toBe(false);
        expect(isFolderValid(folder({ name: "Empty" }))).toBe(false);
        expect(isFolderValid(folder({ name: "One", includedRoomIds: ["!a:x"] }))).toBe(true);
        expect(folderTitle(folder({ name: "Work", emoji: "💼" }))).toBe("💼 Work");
        expect(finalizedFolder(folder({ name: " Work ", emoji: " 💼x " }), (t) => [...t][0] ?? "")).toMatchObject({
            name: "Work",
            emoji: "💼",
        });
        expect(finalizedFolder(folder({ emoji: " " }), (t) => [...t][0] ?? "").emoji).toBeUndefined();
    });

    it("keeps a chat either included or excluded", () => {
        let f = toggleIncluded(folder({}), "!a");
        expect(f.includedRoomIds).toEqual(["!a"]);
        f = toggleExcluded(f, "!a");
        expect(f.includedRoomIds).toEqual([]);
        expect(f.excludedRoomIds).toEqual(["!a"]);
        f = toggleIncluded(f, "!a");
        expect(f.excludedRoomIds).toEqual([]);
        expect(toggleIncluded(f, "!a").includedRoomIds).toEqual([]);
    });
});

describe("folder codec", () => {
    const set = {
        version: 1,
        folders: [
            folder({
                id: "a",
                name: "Work",
                emoji: "💼",
                includedRoomIds: ["!1:x"],
                includeGroups: true,
                excludedRoomIds: ["!2:x"],
                excludeMuted: true,
            }),
            folder({ id: "b", name: "Unread", includeDirect: true, includeChannels: true, excludeRead: true }),
        ],
    };

    it("round-trips and keeps the order", () => {
        const encoded = JSON.parse(JSON.stringify(encodeFolderSet(set)));
        expect(decodeFolderSet(encoded)).toEqual(set);
        expect(decodeFolderSet(encoded)!.folders.map((f) => f.id)).toEqual(["a", "b"]);
        expect(stableJson(encodeFolderSet(decodeFolderSet(encoded)!))).toBe(stableJson(encoded));
    });

    it("writes only names, rules and room IDs", () => {
        const encoded = encodeFolderSet({
            version: 1,
            folders: [folder({ id: "a", name: "W", includedRoomIds: ["!1:x"], includeGroups: true })],
        });
        expect(stableJson(encoded)).toBe(
            '{"folders":[{"exclude":{"muted":false,"read":false,"room_ids":[]},"id":"a","include":{"channels":false,"direct":false,"groups":true,"room_ids":["!1:x"]},"name":"W"}],"version":1}',
        );
    });

    it("decodes tolerantly", () => {
        const decoded = decodeFolderSet({
            version: 1,
            extra: true,
            folders: [
                {
                    id: "a",
                    name: "A",
                    include: { room_ids: ["!1:x", "!1:x", "not-a-room", 5], direct: 1 },
                    future: "x",
                },
                { id: "a", name: "Duplicate" },
                { name: "No id" },
                "garbage",
                { id: "b", name: "B", emoji: "" },
            ],
        })!;
        expect(decoded.folders.map((f) => f.id)).toEqual(["a", "b"]);
        expect(decoded.folders[0].includedRoomIds).toEqual(["!1:x"]);
        expect(decoded.folders[0].includeDirect).toBe(true);
        expect(decoded.folders[1].emoji).toBeUndefined();
        expect(isFolderSetReadOnly(decoded)).toBe(false);
    });

    it("treats a newer version as read-only", () => {
        const decoded = decodeFolderSet({ version: 2, folders: [{ id: "a", name: "A" }] })!;
        expect(isFolderSetReadOnly(decoded)).toBe(true);
        expect(decoded.folders.length).toBe(1);
    });

    it("rejects invalid documents", () => {
        expect(decodeFolderSet("nope")).toBeNull();
        expect(decodeFolderSet({ version: 1 })).toBeNull();
        expect(decodeFolderSet(undefined)).toBeNull();
    });

    it("edits", () => {
        let s = { version: 1, folders: ["a", "b", "c"].map((id) => folder({ id, name: id, includeDirect: true })) };
        s = moveFolder(s, 0, 1);
        expect(s.folders.map((f) => f.id)).toEqual(["b", "a", "c"]);
        expect(moveFolder(s, 0, -1)).toBe(s);
        s = upsertFolder(s, folder({ id: "b", name: "B2", includeDirect: true }));
        expect(s.folders[0].name).toBe("B2");
        s = deleteFolder(s, "a");
        expect(s.folders.map((f) => f.id)).toEqual(["b", "c"]);
        s = { ...s, folders: [{ ...s.folders[0], includedRoomIds: ["!gone:x", "!here:x"] }, s.folders[1]] };
        s = pruneFolders(s, new Set(["!gone:x"]));
        expect(s.folders[0].includedRoomIds).toEqual(["!here:x"]);

        const full = {
            version: 1,
            folders: Array.from({ length: PSST_FOLDERS_MAX }, (_, i) => folder({ id: String(i), includeDirect: true })),
        };
        expect(upsertFolder(full, folder({ id: "extra", includeDirect: true })).folders.length).toBe(PSST_FOLDERS_MAX);
    });
});
