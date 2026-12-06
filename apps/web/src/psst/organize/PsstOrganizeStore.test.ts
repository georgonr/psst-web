/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ClientEvent, MatrixEvent, PendingEventOrdering, Room } from "matrix-js-sdk/src/matrix";

import { stubClient } from "test-utils";
import { PSST_ORGANIZE_UPDATE, PsstOrganizeStore } from "./PsstOrganizeStore";
import { encodeFolderSet, emptyFolder, PSST_FOLDERS_EVENT_TYPE } from "./folders";
import { PSST_SAVED_MESSAGES_EVENT_TYPE } from "./saved";
import { PSST_CHANNEL_EVENT_TYPE } from "../rooms/channels";

const ME = "@me:psst.pro";

function accountEvent(type: string, content: object): MatrixEvent {
    return new MatrixEvent({ type, content });
}

describe("PsstOrganizeStore", () => {
    let client: ReturnType<typeof stubClient>;
    let accountData: Record<string, MatrixEvent>;
    let rooms: Room[];
    let store: PsstOrganizeStore;

    const room = (id: string, joined = true): Room => {
        const r = new Room(id, client, ME, { pendingEventOrdering: PendingEventOrdering.Detached });
        vi.spyOn(r, "getMyMembership").mockReturnValue(joined ? "join" : "invite");
        return r;
    };

    beforeEach(() => {
        localStorage.clear();
        client = stubClient();
        client.getUserId = vi.fn().mockReturnValue(ME);
        accountData = {};
        client.getAccountData = vi.fn((type: string) => accountData[type]) as never;
        rooms = [];
        client.getRoom = vi.fn((id: string) => rooms.find((r) => r.roomId === id) ?? null) as never;
        client.getVisibleRooms = vi.fn(() => rooms);
        store = new PsstOrganizeStore();
    });

    afterEach(() => store.stop());

    it("filters the room list by the selected folder and keeps the open room", () => {
        const group = room("!g:x");
        const channel = room("!c:x");
        channel.currentState.setStateEvents([
            new MatrixEvent({ type: PSST_CHANNEL_EVENT_TYPE, state_key: "", room_id: "!c:x", content: { version: 1 } }),
        ]);
        const other = room("!o:x");
        rooms = [group, channel, other];
        accountData[PSST_FOLDERS_EVENT_TYPE] = accountEvent(
            PSST_FOLDERS_EVENT_TYPE,
            encodeFolderSet({
                version: 1,
                folders: [{ ...emptyFolder("ch"), name: "Channels", includeChannels: true }],
            }),
        );
        store.start(client);
        expect(store.folders.map((f) => f.id)).toEqual(["ch"]);
        const sections = [{ tag: "chats", rooms }];
        expect(store.applyToSections(sections)).toBe(sections); // "All"

        store.selectFolder("ch");
        expect(store.applyToSections(sections)[0].rooms.map((r) => r.roomId)).toEqual(["!c:x"]);
        expect(store.applyToSections(sections, "!o:x")[0].rooms.map((r) => r.roomId)).toEqual(["!c:x", "!o:x"]);
        expect(store.chatCount(store.folders[0])).toBe(1);
        expect(localStorage.getItem("psst_selected_folder")).toBe("ch");
    });

    // PSST (R-2701)
    it("selects the Communities tab and leaves it for All or a folder", () => {
        store.start(client);
        const updates = vi.fn();
        store.on(PSST_ORGANIZE_UPDATE, updates);
        expect(store.communitiesSelected).toBe(false);
        store.selectCommunities();
        expect(store.communitiesSelected).toBe(true);
        expect(localStorage.getItem("psst_communities_tab")).toBe("1");
        store.selectFolder(null); // "All"
        expect(store.communitiesSelected).toBe(false);
        expect(localStorage.getItem("psst_communities_tab")).toBeNull();
        expect(updates).toHaveBeenCalledTimes(2);
    });

    it("follows account data changes and drops a deleted selected folder", () => {
        const updates = vi.fn();
        store.on(PSST_ORGANIZE_UPDATE, updates);
        store.start(client);
        expect(store.folders).toEqual([]);
        const ev = accountEvent(
            PSST_FOLDERS_EVENT_TYPE,
            encodeFolderSet({ version: 1, folders: [{ ...emptyFolder("a"), name: "A", includeDirect: true }] }),
        );
        accountData[PSST_FOLDERS_EVENT_TYPE] = ev;
        client.emit(ClientEvent.AccountData, ev);
        expect(store.folders.map((f) => f.id)).toEqual(["a"]);
        store.selectFolder("a");
        const empty = accountEvent(PSST_FOLDERS_EVENT_TYPE, { version: 1, folders: [] });
        accountData[PSST_FOLDERS_EVENT_TYPE] = empty;
        client.emit(ClientEvent.AccountData, empty);
        expect(store.selectedFolderId).toBeNull();
        expect(updates).toHaveBeenCalled();
    });

    it("writes folders optimistically and reverts on failure", async () => {
        store.start(client);
        client.setAccountData = vi.fn().mockRejectedValue(new Error("offline"));
        const ok = await store.saveFolderSet({
            version: 1,
            folders: [{ ...emptyFolder("a"), name: "A", includeDirect: true }],
        });
        expect(ok).toBe(false);
        expect(store.folders).toEqual([]);
        client.setAccountData = vi.fn().mockResolvedValue({});
        expect(
            await store.saveFolderSet({
                version: 1,
                folders: [{ ...emptyFolder("a"), name: "A", includeDirect: true }],
            }),
        ).toBe(true);
        expect(client.setAccountData).toHaveBeenCalledWith(
            PSST_FOLDERS_EVENT_TYPE,
            expect.objectContaining({ version: 1 }),
        );
    });

    it("does not overwrite folders of a newer version", async () => {
        accountData[PSST_FOLDERS_EVENT_TYPE] = accountEvent(PSST_FOLDERS_EVENT_TYPE, { version: 2, folders: [] });
        store.start(client);
        expect(store.isReadOnly).toBe(true);
        expect(await store.saveFolderSet({ version: 2, folders: [] })).toBe(false);
        expect(client.setAccountData).not.toHaveBeenCalled();
    });

    it("pins the Saved room at the top and treats it as its own kind", async () => {
        const a = room("!a:x");
        const saved = room("!saved:x");
        rooms = [a, saved];
        accountData[PSST_SAVED_MESSAGES_EVENT_TYPE] = accountEvent(PSST_SAVED_MESSAGES_EVENT_TYPE, {
            version: 1,
            room_id: "!saved:x",
            created_ts: 5,
        });
        store.start(client);
        await Promise.resolve();
        expect(store.savedRoomId).toBe("!saved:x");
        expect(store.applyToSections([{ tag: "chats", rooms }])[0].rooms.map((r) => r.roomId)).toEqual([
            "!saved:x",
            "!a:x",
        ]);
        expect(store.chatKind(saved)).toBe("saved");
    });

    it("creates the Saved room on demand and records it", async () => {
        store.start(client);
        client.getAccountDataFromServer = vi.fn().mockResolvedValue(null);
        client.createRoom = vi.fn(async () => {
            rooms.push(room("!new:x"));
            return { room_id: "!new:x" };
        });
        client.setAccountData = vi.fn().mockResolvedValue({});
        expect(await store.resolveSavedRoom(false)).toBeNull();
        expect(client.createRoom).not.toHaveBeenCalled();
        expect(await store.resolveSavedRoom(true)).toBe("!new:x");
        const [options] = (client.createRoom as ReturnType<typeof vi.fn>).mock.calls[0];
        expect(options.initial_state[0].type).toBe("m.room.encryption");
        expect(options.invite).toBeUndefined();
        expect(client.setAccountData).toHaveBeenCalledWith(
            PSST_SAVED_MESSAGES_EVENT_TYPE,
            expect.objectContaining({ room_id: "!new:x", version: 1 }),
        );
    });

    it("adopts the older room another device created meanwhile", async () => {
        store.start(client);
        rooms.push(room("!older:x"));
        client.getAccountDataFromServer = vi
            .fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ version: 1, room_id: "!older:x", created_ts: 1 });
        client.createRoom = vi.fn(async () => {
            rooms.push(room("!mine:x"));
            return { room_id: "!mine:x" };
        });
        expect(await store.resolveSavedRoom(true)).toBe("!older:x");
        expect(client.setAccountData).not.toHaveBeenCalled();
    });
});
