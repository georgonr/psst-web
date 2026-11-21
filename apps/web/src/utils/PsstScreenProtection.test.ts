/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { EventEmitter } from "events";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { MatrixEvent, Room } from "matrix-js-sdk/src/matrix";

import { stubClient } from "test-utils";
import { startPsstScreenProtection } from "./PsstScreenProtection";
import { UPDATE_EVENT } from "../stores/AsyncStore";
import { type RoomViewStore } from "../stores/RoomViewStore";

describe("startPsstScreenProtection", () => {
    const protectedId = "!protected:psst.pro";
    const plainId = "!plain:psst.pro";
    let client: ReturnType<typeof stubClient>;
    let rooms: Record<string, Room>;
    let store: EventEmitter & { roomId: string | null; getRoomId(): string | null };
    let ipc: ReturnType<typeof vi.fn>;

    const protection = (roomId: string, enabled: boolean): MatrixEvent =>
        new MatrixEvent({
            type: "eu.macet.psst.screen_protection",
            state_key: "",
            sender: "@alice:psst.pro",
            room_id: roomId,
            content: { enabled },
            event_id: `$p${Math.random()}`,
        });

    beforeEach(() => {
        client = stubClient();
        rooms = {
            [protectedId]: new Room(protectedId, client, "@alice:psst.pro"),
            [plainId]: new Room(plainId, client, "@alice:psst.pro"),
        };
        rooms[protectedId].currentState.setStateEvents([protection(protectedId, true)]);
        client.getRoom = (id?: string) => (id ? (rooms[id] ?? null) : null);
        store = Object.assign(new EventEmitter(), {
            roomId: null as string | null,
            getRoomId(this: { roomId: string | null }) {
                return this.roomId;
            },
        });
        ipc = vi.fn().mockResolvedValue(true);
        window.electron = { psstScreenProtection: ipc } as any;
    });

    afterEach(() => {
        window.electron = undefined;
    });

    it("follows the open room and its state", () => {
        const stop = startPsstScreenProtection(client, store as unknown as RoomViewStore);
        expect(ipc).toHaveBeenLastCalledWith(false);

        store.roomId = protectedId;
        store.emit(UPDATE_EVENT);
        expect(ipc).toHaveBeenLastCalledWith(true);

        store.roomId = plainId;
        store.emit(UPDATE_EVENT);
        expect(ipc).toHaveBeenLastCalledWith(false);

        // protection turned on in the open room
        const ev = protection(plainId, true);
        rooms[plainId].currentState.setStateEvents([ev]);
        client.emit("RoomState.events" as any, ev, rooms[plainId].currentState, null);
        expect(ipc).toHaveBeenLastCalledWith(true);

        const calls = ipc.mock.calls.length;
        store.emit(UPDATE_EVENT); // no change → no IPC
        expect(ipc.mock.calls.length).toBe(calls);

        stop();
        expect(ipc).toHaveBeenLastCalledWith(false);
    });

    it("does nothing in a browser", () => {
        window.electron = undefined;
        const stop = startPsstScreenProtection(client, store as unknown as RoomViewStore);
        stop();
        expect(ipc).not.toHaveBeenCalled();
    });
});
