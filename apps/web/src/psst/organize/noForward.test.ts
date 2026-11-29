/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, beforeEach } from "vitest";
import { MatrixEvent, Room } from "matrix-js-sdk/src/matrix";

import { stubClient } from "test-utils";
import {
    isNoForwardContentEnabled,
    isNoForwardEvent,
    isNoForwardRoom,
    noForwardContent,
    PSST_NO_FORWARD_EVENT_TYPE,
    setNoForward,
    textForNoForwardEvent,
} from "./noForward";
import { withPsstNoForwardHints } from "./noForwardHints";
import { textForEvent } from "../../TextForEvent";

const ROOM_ID = "!room:psst.pro";

function stateEvent(content: object, prevContent: object = {}): MatrixEvent {
    return new MatrixEvent({
        type: PSST_NO_FORWARD_EVENT_TYPE,
        state_key: "",
        sender: "@alice:psst.pro",
        room_id: ROOM_ID,
        content,
        unsigned: { prev_content: prevContent },
        event_id: `$nf${Math.random()}`,
    });
}

describe("no forwarding", () => {
    let client: ReturnType<typeof stubClient>;
    let room: Room;

    beforeEach(() => {
        client = stubClient();
        room = new Room(ROOM_ID, client, "@alice:psst.pro");
        client.getRoom = (id: string) => (id === ROOM_ID ? room : null);
    });

    it("decodes like iOS", () => {
        expect(isNoForwardContentEnabled({ enabled: true })).toBe(true);
        expect(isNoForwardContentEnabled({ enabled: 1 })).toBe(true);
        expect(isNoForwardContentEnabled({ enabled: false })).toBe(false);
        expect(isNoForwardContentEnabled({})).toBe(false);
        expect(isNoForwardContentEnabled(undefined)).toBe(false);
        expect(isNoForwardContentEnabled("garbage")).toBe(false);
        expect(JSON.stringify(noForwardContent(true))).toBe('{"enabled":true}');
        expect(JSON.stringify(noForwardContent(false))).toBe('{"enabled":false}');
    });

    it("reads the room state and restricts the room's events", () => {
        const message = new MatrixEvent({ type: "m.room.message", room_id: ROOM_ID, content: { body: "x" } });
        expect(isNoForwardRoom(room)).toBe(false);
        expect(isNoForwardEvent(client, message)).toBe(false);
        expect(withPsstNoForwardHints(message, null)).toBeNull();

        room.currentState.setStateEvents([stateEvent({ enabled: true })]);
        expect(isNoForwardRoom(room)).toBe(true);
        expect(isNoForwardEvent(client, message)).toBe(true);
    });

    it("turns off media downloads through the render hints", async () => {
        room.currentState.setStateEvents([stateEvent({ enabled: true })]);
        const message = new MatrixEvent({ type: "m.room.message", room_id: ROOM_ID, content: { msgtype: "m.image" } });
        const hints = withPsstNoForwardHints(message, { allowEditingEvent: true } as {
            allowEditingEvent?: boolean;
            allowDownloadingMedia?: () => Promise<boolean>;
        });
        expect(hints?.allowEditingEvent).toBe(true);
        await expect(hints!.allowDownloadingMedia!()).resolves.toBe(false);
    });

    it("sends the state event", async () => {
        await setNoForward(client, ROOM_ID, true);
        expect(client.sendStateEvent).toHaveBeenCalledWith(ROOM_ID, PSST_NO_FORWARD_EVENT_TYPE, { enabled: true }, "");
    });

    it("describes changes in the timeline", () => {
        expect(textForNoForwardEvent(stateEvent({ enabled: true }), "Anna")).toContain("Anna");
        expect(textForNoForwardEvent(stateEvent({ enabled: false }, { enabled: true }), "Anna")).toContain("Anna");
        expect(textForNoForwardEvent(stateEvent({ enabled: true }), "A")).not.toBe(
            textForNoForwardEvent(stateEvent({ enabled: false }, { enabled: true }), "A"),
        );
        // turning off something that was never on says nothing
        expect(textForNoForwardEvent(stateEvent({ enabled: false }), "Anna")).toBeNull();
        expect(textForEvent(stateEvent({ enabled: true }), client)).toContain("forwarding");
    });
});
