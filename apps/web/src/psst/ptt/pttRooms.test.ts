/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, beforeEach, vi } from "vitest";
import { MatrixEvent, PushRuleKind, Room, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { stubClient } from "test-utils";
import { stableJson } from "../test/stableJson";
import {
    activePttRoomIdOf,
    canChangePtt,
    isPsstPttRoom,
    isPsstPttRoomId,
    isRoomCreator,
    pttRoomIdToReuse,
    sendPttWake,
    setPttEnabled,
    silencePttRoom,
} from "./pttRooms";
import { pttCreateRoomOptions, PSST_PTT_STATE_TYPE } from "./pttCodec";
import { isRoomVisible } from "../../stores/room-list-v3/isRoomVisible";

const ME = "@userId:matrix.org";
const PARENT = "!parent:psst.pro";
const PTT = "!ptt:psst.pro";

function createEvent(roomId: string, type?: string): MatrixEvent {
    return new MatrixEvent({
        type: "m.room.create",
        state_key: "",
        sender: ME,
        room_id: roomId,
        content: type ? { type, room_version: "12" } : { room_version: "12" },
        event_id: `$create${roomId}`,
    });
}

function pttState(content: object, prevContent?: object): MatrixEvent {
    return new MatrixEvent({
        type: PSST_PTT_STATE_TYPE,
        state_key: "",
        sender: ME,
        room_id: PARENT,
        content,
        unsigned: prevContent ? { prev_content: prevContent } : {},
        event_id: `$ptt${Math.random()}`,
    });
}

describe("walkie-talkie rooms", () => {
    let client: MatrixClient;
    let parent: Room;
    let ptt: Room;

    beforeEach(() => {
        client = stubClient();
        parent = new Room(PARENT, client, ME);
        parent.currentState.setStateEvents([createEvent(PARENT)]);
        ptt = new Room(PTT, client, ME);
        ptt.currentState.setStateEvents([createEvent(PTT, "eu.macet.psst.ptt")]);
        vi.mocked(client.getRoom).mockImplementation((id) => (id === PARENT ? parent : id === PTT ? ptt : null));
        vi.mocked(client.getRooms).mockReturnValue([parent, ptt]);
    });

    it("recognises PTT rooms by their create type and hides them from the room list", () => {
        expect(isPsstPttRoom(ptt)).toBe(true);
        expect(isPsstPttRoom(parent)).toBe(false);
        expect(isPsstPttRoom(null)).toBe(false);
        expect(isPsstPttRoomId(client, PTT)).toBe(true);
        expect(isPsstPttRoomId(client, "!unknown")).toBe(false);
        expect(isRoomVisible(ptt)).toBe(false);
        expect(isRoomVisible(parent)).toBe(true);
    });

    it("reads the parent's state", () => {
        expect(activePttRoomIdOf(parent)).toBeNull();
        parent.currentState.setStateEvents([pttState({ enabled: true, room_id: PTT, version: 1 })]);
        expect(activePttRoomIdOf(parent)).toBe(PTT);
        parent.currentState.setStateEvents([pttState({ enabled: false, version: 1 })]);
        expect(activePttRoomIdOf(parent)).toBeNull();
    });

    it("turning on creates the PTT room with the spec's options and sets the state", async () => {
        vi.mocked(client.getRooms).mockReturnValue([parent]);
        vi.mocked(client.createRoom).mockResolvedValue({ room_id: "!new:psst.pro" });
        await setPttEnabled(client, parent, true);
        expect(client.createRoom).toHaveBeenCalledTimes(1);
        expect(stableJson(vi.mocked(client.createRoom).mock.calls[0][0])).toBe(
            stableJson(pttCreateRoomOptions(PARENT)),
        );
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            PARENT,
            "eu.macet.psst.ptt",
            { enabled: true, room_id: "!new:psst.pro", version: 1 },
            "",
        );
    });

    it("turning off keeps the PTT room, turning on again reuses it", async () => {
        await setPttEnabled(client, parent, false);
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            PARENT,
            "eu.macet.psst.ptt",
            { enabled: false, version: 1 },
            "",
        );
        expect(stableJson(vi.mocked(client.sendStateEvent).mock.calls[0][2])).toBe('{"enabled":false,"version":1}');

        // the previous content still names the room
        parent.currentState.setStateEvents([
            pttState({ enabled: false, version: 1 }, { enabled: true, room_id: PTT, version: 1 }),
        ]);
        expect(pttRoomIdToReuse(client, parent)).toBe(PTT);
        await setPttEnabled(client, parent, true);
        expect(client.createRoom).not.toHaveBeenCalled();
        expect(client.sendStateEvent).toHaveBeenLastCalledWith(
            PARENT,
            "eu.macet.psst.ptt",
            { enabled: true, room_id: PTT, version: 1 },
            "",
        );
    });

    it("finds a known PTT room of the parent to reuse", () => {
        ptt.currentState.setStateEvents([
            new MatrixEvent({
                type: "eu.macet.psst.ptt_room",
                state_key: "",
                sender: ME,
                room_id: PTT,
                content: { parent: PARENT, version: 1 },
                event_id: "$pttroom",
            }),
        ]);
        expect(pttRoomIdToReuse(client, parent)).toBe(PTT);
    });

    // PSST (R-2701): QA regression — a PTT room left by everyone cannot be joined again
    it("turning on again with a PTT room that cannot be joined any more creates a new one", async () => {
        parent.currentState.setStateEvents([
            pttState({ enabled: false, version: 1 }, { enabled: true, room_id: "!dead:psst.pro", version: 1 }),
        ]);
        vi.mocked(client.joinRoom).mockRejectedValue(new Error("no servers that are in the room"));
        vi.mocked(client.createRoom).mockResolvedValue({ room_id: "!new:psst.pro" });
        await setPttEnabled(client, parent, true);
        expect(client.joinRoom).toHaveBeenCalledWith("!dead:psst.pro", { viaServers: ["matrix.org"] });
        expect(client.createRoom).toHaveBeenCalledTimes(1);
        expect(client.sendStateEvent).toHaveBeenLastCalledWith(
            PARENT,
            "eu.macet.psst.ptt",
            { enabled: true, room_id: "!new:psst.pro", version: 1 },
            "",
        );
    });

    it("a reusable PTT room created by someone else: probed with a join, then left again", async () => {
        const other = new Room("!other:psst.pro", client, ME);
        other.currentState.setStateEvents([
            new MatrixEvent({
                type: "m.room.create",
                state_key: "",
                sender: "@admin:psst.pro",
                room_id: "!other:psst.pro",
                content: { type: "eu.macet.psst.ptt", room_version: "12" },
                event_id: "$createother",
            }),
        ]);
        vi.mocked(client.getRoom).mockImplementation((id) =>
            id === PARENT ? parent : id === "!other:psst.pro" ? other : null,
        );
        parent.currentState.setStateEvents([
            pttState({ enabled: false, version: 1 }, { enabled: true, room_id: "!other:psst.pro", version: 1 }),
        ]);
        vi.mocked(client.joinRoom).mockResolvedValue(other);
        vi.mocked(client.leave).mockResolvedValue({});
        await setPttEnabled(client, parent, true);
        expect(client.createRoom).not.toHaveBeenCalled();
        expect(client.leave).toHaveBeenCalledWith("!other:psst.pro");
        expect(client.sendStateEvent).toHaveBeenLastCalledWith(
            PARENT,
            "eu.macet.psst.ptt",
            { enabled: true, room_id: "!other:psst.pro", version: 1 },
            "",
        );
    });

    it("recognises the creator of a room (room v12, also additional_creators)", () => {
        expect(isRoomCreator(ptt, ME)).toBe(true);
        expect(isRoomCreator(ptt, "@boris:psst.pro")).toBe(false);
        ptt.currentState.setStateEvents([
            new MatrixEvent({
                type: "m.room.create",
                state_key: "",
                sender: "@admin:psst.pro",
                room_id: PTT,
                content: { type: "eu.macet.psst.ptt", room_version: "12", additional_creators: ["@boris:psst.pro"] },
                event_id: "$create2",
            }),
        ]);
        expect(isRoomCreator(ptt, "@boris:psst.pro")).toBe(true);
        expect(isRoomCreator(ptt, ME)).toBe(false);
        expect(isRoomCreator(null, ME)).toBe(false);
    });

    it("only admins may change it", () => {
        vi.spyOn(parent, "getMyMembership").mockReturnValue(KnownMembership.Join);
        const member = { powerLevel: 0 } as ReturnType<Room["getMember"]>;
        vi.spyOn(parent, "getMember").mockReturnValue(member);
        vi.spyOn(parent.currentState, "maySendStateEvent").mockReturnValue(true);
        expect(canChangePtt(parent, client)).toBe(false);
        member!.powerLevel = 50;
        expect(canChangePtt(parent, client)).toBe(true);
        vi.spyOn(parent.currentState, "maySendStateEvent").mockReturnValue(false);
        expect(canChangePtt(parent, client)).toBe(false);
    });

    it("silences the PTT room with a room push rule without actions", async () => {
        client.addPushRule = vi.fn().mockResolvedValue({});
        await silencePttRoom(client, PTT);
        expect(client.addPushRule).toHaveBeenCalledWith("global", PushRuleKind.RoomSpecific, PTT, { actions: [] });
    });

    it("sends the wake request with the access token and ignores failures", async () => {
        vi.mocked(client.getAccessToken).mockReturnValue("token");
        vi.mocked(client.getHomeserverUrl).mockReturnValue("https://chat.psst.pro");
        const fetchFn = vi.fn().mockRejectedValue(new TypeError("CORS"));
        expect(() => sendPttWake(client, PTT, fetchFn)).not.toThrow();
        expect(fetchFn).toHaveBeenCalledTimes(1);
        const [url, init] = fetchFn.mock.calls[0];
        expect(url).toBe("https://chat.psst.pro/_psst/ptt/wake");
        expect(init.method).toBe("POST");
        expect(init.headers.Authorization).toBe("Bearer token");
        expect(init.body).toBe('{"room_id":"!ptt:psst.pro"}');
        await Promise.resolve();

        vi.mocked(client.getAccessToken).mockReturnValue(null);
        sendPttWake(client, PTT, fetchFn);
        expect(fetchFn).toHaveBeenCalledTimes(1);
    });
});
