/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Port of iOS SyncAndPrivacyTests: the sync engine against a fake homeserver shared by two "devices".

import { describe, it, expect } from "vitest";
import { type PrivateRoomState, type PrivateStoreBackend, type SnapshotLoad, PsstNicknameSync } from "./nicknameSync";
import { PsstNicknameStore } from "./nicknameStore";
import { decodeNicknames, decodePrivateStoreRecord, effectiveNames } from "./nicknames";
import { type RawFetch } from "../common/matrixRaw";

const jan = "@jan:psst.pro";
const eva = "@eva:psst.pro";

class FakeServer {
    public accountData: Record<string, unknown> | null = null;
    public rooms = new Map<string, Record<string, unknown>[]>();
    public encrypted = new Set<string>();
    public created = 0;
    public nextRoom = 1;
    /** Everything the server can read in the clear (account data, room name / topic). */
    public plaintextSeen: string[] = [];
}

class FakeDevice implements PrivateStoreBackend {
    public readonly ownUserId = "@me:psst.pro";
    public knownRooms = new Set<string>();
    public canDecrypt = true;
    public offline = false;
    public observers = new Map<string, (s: unknown) => void>();

    public constructor(private readonly server: FakeServer) {}

    public async fetchPointer(): Promise<RawFetch> {
        if (this.offline) return { kind: "failed" };
        return this.server.accountData ? { kind: "content", content: this.server.accountData } : { kind: "notSet" };
    }
    public localPointer(): Record<string, unknown> | undefined {
        return this.server.accountData ?? undefined;
    }
    public async writePointer(content: Record<string, unknown>): Promise<boolean> {
        if (this.offline) return false;
        this.server.accountData = content;
        this.server.plaintextSeen.push(JSON.stringify(content));
        return true;
    }
    public async createPrivateRoom(): Promise<string | null> {
        if (this.offline) return null;
        const id = `!private${this.server.nextRoom++}:psst.pro`;
        this.server.rooms.set(id, []);
        this.server.encrypted.add(id);
        this.server.created++;
        this.server.plaintextSeen.push("psst: súkromné nastavenia");
        this.knownRooms.add(id);
        return id;
    }
    public async state(roomId: string): Promise<PrivateRoomState> {
        if (!this.knownRooms.has(roomId)) return "unknown";
        return this.server.encrypted.has(roomId) ? "usable" : "unusable";
    }
    public async loadSnapshots(roomId: string): Promise<SnapshotLoad> {
        const contents = this.server.rooms.get(roomId);
        if (this.offline || !contents) return { kind: "failed" };
        if (!this.canDecrypt && contents.length) return { kind: "undecryptable" };
        return { kind: "loaded", contents: [...contents] };
    }
    public async send(roomId: string, content: Record<string, unknown>): Promise<boolean> {
        if (this.offline || !this.server.encrypted.has(roomId)) return false;
        this.server.rooms.get(roomId)!.push(content);
        return true;
    }
    public observe(roomId: string, onSnapshot: (s: unknown) => void): () => void {
        this.observers.set(roomId, onSnapshot);
        return () => this.observers.delete(roomId);
    }
    public noticeBody(): string {
        return "psst: súkromné nastavenia (kontaktné mená).";
    }
}

async function makeDevice(server: FakeServer): Promise<[PsstNicknameSync, FakeDevice]> {
    let now = 1000;
    const sync = new PsstNicknameSync(new PsstNicknameStore(), () => ++now);
    const device = new FakeDevice(server);
    await sync.attach(device);
    return [sync, device];
}

function last(server: FakeServer, roomId: string): Record<string, unknown> {
    const list = server.rooms.get(roomId)!;
    return list[list.length - 1];
}

describe("PSST (R-2612, L2-19) nickname sync", () => {
    it("the first edit creates an encrypted room and publishes", async () => {
        const server = new FakeServer();
        const [sync] = await makeDevice(server);
        await sync.refresh();
        expect(server.rooms.size).toBe(0); // nothing created by just looking

        await sync.setNickname(jan, "Janko");
        expect(server.created).toBe(1);
        const roomId = decodePrivateStoreRecord(server.accountData)!.roomId;
        expect(roomId).toBe(sync.roomId);
        expect(server.encrypted.has(roomId)).toBe(true);
        expect(decodeNicknames(last(server, roomId))?.[jan]?.name).toBe("Janko");
        expect(sync.store.status).toBe("synced");
        expect(sync.store.needsPublish).toBe(false);
        expect(sync.store.isPrivateStoreRoom(roomId)).toBe(true);
    });

    it("a second device reads, concurrent edits merge without ping-pong", async () => {
        const server = new FakeServer();
        const [phone, phoneDevice] = await makeDevice(server);
        await phone.setNickname(jan, "Janko");
        const roomId = phone.roomId!;

        const [tablet, tabletDevice] = await makeDevice(server);
        tabletDevice.knownRooms.add(roomId);
        await tablet.refresh();
        expect(tablet.store.nickname(jan)).toBe("Janko");

        await phone.setNickname(jan, "Jano");
        const phoneSnapshot = last(server, roomId);
        tabletDevice.offline = true;
        await tablet.setNickname(eva, "Evka");
        expect(tablet.store.status).toBe("pending");
        tabletDevice.offline = false;
        tabletDevice.observers.get(roomId)?.(phoneSnapshot);
        await tablet.refresh();

        expect(effectiveNames(decodeNicknames(last(server, roomId))!)).toEqual({ [jan]: "Jano", [eva]: "Evka" });
        phoneDevice.observers.get(roomId)?.(last(server, roomId));
        await phone.refresh();
        expect(effectiveNames(phone.store.map)).toEqual(effectiveNames(tablet.store.map));
        const count = server.rooms.get(roomId)!.length;
        phoneDevice.observers.get(roomId)?.(last(server, roomId));
        await phone.refresh();
        expect(server.rooms.get(roomId)!.length).toBe(count);
    });

    it("a restore on one device removes the name everywhere", async () => {
        const server = new FakeServer();
        const [phone] = await makeDevice(server);
        await phone.setNickname(jan, "Janko");
        const roomId = phone.roomId!;
        const [tablet, tabletDevice] = await makeDevice(server);
        tabletDevice.knownRooms.add(roomId);
        await tablet.refresh();
        await tablet.setNickname(jan, null);
        await phone.refresh();
        expect(phone.store.nickname(jan)).toBeNull();
    });

    it("a fresh device without keys keeps waiting and doesn't overwrite", async () => {
        const server = new FakeServer();
        const [phone] = await makeDevice(server);
        await phone.setNickname(jan, "Janko");
        const roomId = phone.roomId!;
        const [fresh, freshDevice] = await makeDevice(server);
        freshDevice.knownRooms.add(roomId);
        freshDevice.canDecrypt = false;
        const before = server.rooms.get(roomId)!.length;
        await fresh.refresh();
        expect(fresh.store.status).toBe("waitingForKeys");
        expect(server.rooms.get(roomId)!.length).toBe(before);
        freshDevice.canDecrypt = true;
        await fresh.refresh();
        expect(fresh.store.nickname(jan)).toBe("Janko");
    });

    it("an offline first edit doesn't create a room (no duplicate)", async () => {
        const server = new FakeServer();
        const [sync, device] = await makeDevice(server);
        device.offline = true;
        await sync.setNickname(jan, "Janko");
        expect(server.created).toBe(0);
        expect(sync.store.status).toBe("pending");
        device.offline = false;
        await sync.refresh();
        // refresh never creates; the pending edit is published once a room exists (next edit creates it)
        await sync.setNickname(eva, "Evka");
        expect(server.created).toBe(1);
        expect(effectiveNames(decodeNicknames(last(server, sync.roomId!))!)).toEqual({ [jan]: "Janko", [eva]: "Evka" });
    });

    it("never writes to an unencrypted room", async () => {
        const server = new FakeServer();
        server.accountData = { version: 1, room_id: "!plain:psst.pro", created_ts: 1 };
        server.rooms.set("!plain:psst.pro", []);
        const [sync, device] = await makeDevice(server);
        device.knownRooms.add("!plain:psst.pro");
        await sync.setNickname(jan, "Janko");
        expect(server.rooms.get("!plain:psst.pro")).toEqual([]);
        expect(sync.roomId).not.toBe("!plain:psst.pro");
    });

    it("ignores snapshots from other senders", async () => {
        const server = new FakeServer();
        const [sync, device] = await makeDevice(server);
        await sync.setNickname(jan, "Janko");
        device.observers.get(sync.roomId!)?.({
            type: "m.room.message",
            sender: "@mallory:psst.pro",
            content: {
                "msgtype": "m.notice",
                "body": "x",
                "eu.macet.psst.nicknames": { names: { [jan]: { name: "Evil", ts: 9e12 } } },
            },
        });
        expect(sync.store.nickname(jan)).toBe("Janko");
    });

    it("only the room ID is outside the encrypted payload", async () => {
        const server = new FakeServer();
        const [sync] = await makeDevice(server);
        await sync.setNickname(jan, "Janko Hraško");
        for (const seen of server.plaintextSeen) {
            expect(seen).not.toContain("Janko");
            expect(seen).not.toContain(jan);
        }
        expect(Object.keys(server.accountData!).sort()).toEqual(["created_ts", "room_id", "version"]);
        expect(String(last(server, sync.roomId!)["body"])).not.toContain("Janko");
    });
});
