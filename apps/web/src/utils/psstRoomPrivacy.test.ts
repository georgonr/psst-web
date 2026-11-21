/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, beforeEach } from "vitest";
import { EventType, MatrixEvent, Room } from "matrix-js-sdk/src/matrix";

import { stubClient } from "test-utils";
import {
    getRoomMaxLifetime,
    isExpiredByRetention,
    isRetentionRedaction,
    isScreenProtectionEnabled,
    retentionLabel,
    setRoomRetention,
    setScreenProtection,
    textForRetentionEvent,
    textForScreenProtectionEvent,
} from "./psstRoomPrivacy";
import { textForEvent } from "../TextForEvent";
import shouldHideEvent from "../shouldHideEvent";
import { getEventDisplayInfo } from "./EventRenderingUtils";

const ROOM_ID = "!room:psst.pro";
const ALICE = "@alice:psst.pro";

function stateEvent(type: string, content: object, prevContent: object = {}): MatrixEvent {
    return new MatrixEvent({
        type,
        state_key: "",
        sender: ALICE,
        room_id: ROOM_ID,
        content,
        unsigned: { prev_content: prevContent },
        event_id: `$${type}${Math.random()}`,
    });
}

function message(ts: number): MatrixEvent {
    return new MatrixEvent({
        type: EventType.RoomMessage,
        sender: ALICE,
        room_id: ROOM_ID,
        origin_server_ts: ts,
        content: { msgtype: "m.text", body: "hi" },
        event_id: `$msg${ts}`,
    });
}

describe("psstRoomPrivacy", () => {
    let client: ReturnType<typeof stubClient>;
    let room: Room;

    beforeEach(() => {
        client = stubClient();
        room = new Room(ROOM_ID, client, ALICE);
        client.getRoom = (id?: string) => (id === ROOM_ID ? room : null);
    });

    it("labels the psst choices and other values", () => {
        expect(retentionLabel(null)).toBe("Off");
        expect(retentionLabel(0)).toBe("Off");
        expect(retentionLabel(300000)).toBe("5 minutes");
        expect(retentionLabel(3600000)).toBe("1 hour");
        expect(retentionLabel(86400000)).toBe("1 day");
        expect(retentionLabel(604800000)).toBe("1 week");
        expect(retentionLabel(3 * 86400000)).toBe("Custom (3d)");
    });

    it("reads m.room.retention and decides which messages are expired", () => {
        expect(getRoomMaxLifetime(room.currentState)).toBeNull();
        room.currentState.setStateEvents([stateEvent("m.room.retention", { max_lifetime: 300000 })]);
        expect(getRoomMaxLifetime(room.currentState)).toBe(300000);

        const now = 1_000_000_000;
        expect(isExpiredByRetention(message(now - 300001), room, now)).toBe(true);
        expect(isExpiredByRetention(message(now - 1000), room, now)).toBe(false);
        // state events never disappear
        expect(isExpiredByRetention(stateEvent(EventType.RoomTopic, { topic: "x" }), room, now + 1e12)).toBe(false);

        room.currentState.setStateEvents([stateEvent("m.room.retention", {})]);
        expect(getRoomMaxLifetime(room.currentState)).toBeNull();
        expect(isExpiredByRetention(message(0), room, now)).toBe(false);
    });

    it("hides expired messages and messages removed by the js-sdk retention policy", () => {
        room.currentState.setStateEvents([stateEvent("m.room.retention", { max_lifetime: 300000 })]);
        expect(shouldHideEvent(message(Date.now() - 600000))).toBe(true);
        expect(shouldHideEvent(message(Date.now()))).toBe(false);

        const removed = message(Date.now());
        removed.makeRedacted(
            new MatrixEvent({
                type: EventType.RoomRedaction,
                event_id: "$synthetic_redaction",
                room_id: ROOM_ID,
                sender: ALICE,
                redacts: removed.getId(),
                content: { reason: "Retention policy" },
            }),
            room,
        );
        expect(isRetentionRedaction(removed)).toBe(true);
        expect(shouldHideEvent(removed)).toBe(true);
    });

    it("sends the spec contents", async () => {
        await setRoomRetention(client, ROOM_ID, 3600000);
        expect(client.sendStateEvent).toHaveBeenCalledWith(ROOM_ID, "m.room.retention", { max_lifetime: 3600000 }, "");
        await setRoomRetention(client, ROOM_ID, 0);
        expect(client.sendStateEvent).toHaveBeenCalledWith(ROOM_ID, "m.room.retention", {}, "");
        await setScreenProtection(client, ROOM_ID, true);
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            ROOM_ID,
            "eu.macet.psst.screen_protection",
            { enabled: true },
            "",
        );
    });

    it("has timeline texts for both state events", () => {
        expect(textForRetentionEvent(stateEvent("m.room.retention", { max_lifetime: 86400000 }), "Alice")).toBe(
            "Alice turned on disappearing messages: 1 day",
        );
        expect(textForRetentionEvent(stateEvent("m.room.retention", {}, { max_lifetime: 86400000 }), "Alice")).toBe(
            "Alice turned off disappearing messages",
        );
        expect(textForRetentionEvent(stateEvent("m.room.retention", {}), "Alice")).toBeNull();

        expect(
            textForScreenProtectionEvent(stateEvent("eu.macet.psst.screen_protection", { enabled: true }), "Alice"),
        ).toBe("Alice turned on screen protection");
        expect(
            textForScreenProtectionEvent(
                stateEvent("eu.macet.psst.screen_protection", { enabled: false }, { enabled: true }),
                "Alice",
            ),
        ).toBe("Alice turned off screen protection");

        // wired into TextForEvent
        const ev = stateEvent("eu.macet.psst.screen_protection", { enabled: true });
        expect(textForEvent(ev, client)).toBe(`${ALICE} turned on screen protection`);
        expect(textForEvent(stateEvent("m.room.retention", { max_lifetime: 300000 }), client)).toBe(
            `${ALICE} turned on disappearing messages: 5 minutes`,
        );
    });

    it("renders both state events as timeline tiles", () => {
        const info = getEventDisplayInfo(client, stateEvent("m.room.retention", { max_lifetime: 300000 }), false);
        expect(info.hasRenderer).toBe(true);
        const info2 = getEventDisplayInfo(
            client,
            stateEvent("eu.macet.psst.screen_protection", { enabled: true }),
            false,
        );
        expect(info2.hasRenderer).toBe(true);
    });

    it("reads screen protection", () => {
        expect(isScreenProtectionEnabled(room.currentState)).toBe(false);
        room.currentState.setStateEvents([stateEvent("eu.macet.psst.screen_protection", { enabled: true })]);
        expect(isScreenProtectionEnabled(room.currentState)).toBe(true);
    });

    it("shows the screenshot notice like any notice", () => {
        const notice = new MatrixEvent({
            type: EventType.RoomMessage,
            sender: ALICE,
            room_id: ROOM_ID,
            origin_server_ts: Date.now(),
            content: { "msgtype": "m.notice", "body": "📸 Alice took a screenshot", "eu.macet.psst.screenshot": true },
            event_id: "$shot",
        });
        expect(shouldHideEvent(notice)).toBe(false);
        expect(getEventDisplayInfo(client, notice, false).hasRenderer).toBe(true);
    });
});
