/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { MatrixEvent, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { type MatrixRTCSession } from "matrix-js-sdk/src/matrixrtc";

import { stubClient } from "test-utils";
import { PsstPttSession } from "./pttSession";
import { type PttTone } from "./pttTones";

const ME = "@userId:matrix.org";
const BORIS = "@boris:psst.pro";
const PARENT = "!parent:psst.pro";
const PTT = "!ptt:psst.pro";

describe("walkie-talkie session (floor control)", () => {
    let client: MatrixClient;
    let now: number;
    let tones: PttTone[];
    let wakes: string[];
    let memberships: Array<{ sender: string }>;
    let session: PsstPttSession;

    const floorEvent = (sender: string, action: string, seq: number, ts: number): MatrixEvent =>
        new MatrixEvent({
            type: "eu.macet.psst.ptt_floor",
            sender,
            room_id: PTT,
            content: { action, seq, version: 1 },
            origin_server_ts: ts,
            event_id: `$${sender}${action}${seq}${ts}`,
        });

    const sent = (): Array<[string, string, unknown]> =>
        vi.mocked(client.sendEvent).mock.calls.map((c) => [String(c[0]), String(c[1]), c[2]]);

    beforeEach(() => {
        vi.useFakeTimers();
        client = stubClient();
        vi.mocked(client.sendEvent).mockResolvedValue({ event_id: "$sent" });
        now = 1_000_000;
        tones = [];
        wakes = [];
        memberships = [{ sender: BORIS }, { sender: ME }];
        session = new PsstPttSession({
            now: () => now,
            playTone: (t) => tones.push(t),
            wake: (_c, roomId) => wakes.push(roomId),
        });
        session.connectForTest(client, PARENT, PTT, { memberships } as unknown as MatrixRTCSession);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("press with a free floor: take, start tone, transmitting, wake after the take; release: end tone", async () => {
        session.press();
        expect(session.view.transmitting).toBe(true);
        expect(tones).toEqual(["start"]);
        expect(sent()).toEqual([[PTT, "eu.macet.psst.ptt_floor", { action: "take", seq: 1, version: 1 }]]);
        expect(JSON.stringify(sent()[0][2])).toBe('{"action":"take","seq":1,"version":1}');
        await vi.advanceTimersByTimeAsync(0);
        expect(wakes).toEqual([PTT]);

        session.release();
        expect(session.view.transmitting).toBe(false);
        expect(tones).toEqual(["start", "end"]);
        expect(sent()[1]).toEqual([PTT, "eu.macet.psst.ptt_floor", { action: "release", seq: 1, version: 1 }]);
        expect(JSON.stringify(sent()[1][2])).toBe('{"action":"release","seq":1,"version":1}');
    });

    it("press while someone else speaks: busy tone, no take", () => {
        session.handleEventForTest(floorEvent(BORIS, "take", 3, now - 100));
        expect(session.view.holderId).toBe(BORIS);
        expect(tones).toEqual(["start"]); // receivers hear the start tone too
        session.press();
        expect(session.view.transmitting).toBe(false);
        expect(session.view.busy).toBe(true);
        expect(tones).toEqual(["start", "busy"]);
        expect(sent()).toEqual([]);

        session.handleEventForTest(floorEvent(BORIS, "release", 3, now));
        expect(session.view.holderId).toBeNull();
        expect(tones).toEqual(["start", "busy", "end"]);
    });

    it("a take of someone who left the session does not hold the floor", () => {
        memberships.splice(0, 1);
        session.handleEventForTest(floorEvent(BORIS, "take", 3, now - 100));
        expect(session.view.holderId).toBeNull();
    });

    it("conflict: an earlier remote take wins — we mute, play busy and release", () => {
        session.press();
        // Boris's take reached the server before ours
        session.handleEventForTest(floorEvent(BORIS, "take", 1, now - 50));
        expect(session.view.transmitting).toBe(false);
        expect(session.view.holderId).toBe(BORIS);
        expect(tones).toEqual(["start", "busy"]);
        expect(sent()[1]).toEqual([PTT, "eu.macet.psst.ptt_floor", { action: "release", seq: 1, version: 1 }]);
    });

    it("conflict: a later remote take loses — we keep transmitting", () => {
        session.press();
        session.handleEventForTest(floorEvent(BORIS, "take", 1, now + 30));
        expect(session.view.transmitting).toBe(true);
        expect(session.view.holderId).toBe(ME);
    });

    it("conflict at the same timestamp: the smaller user ID wins", () => {
        session.press();
        // "@boris…" < "@userId…"
        session.handleEventForTest(floorEvent(BORIS, "take", 1, now));
        expect(session.view.transmitting).toBe(false);
    });

    it("releases automatically after 60 s", () => {
        session.press();
        vi.advanceTimersByTime(59_999);
        expect(session.view.transmitting).toBe(true);
        vi.advanceTimersByTime(1);
        expect(session.view.transmitting).toBe(false);
        expect(sent()[1][2]).toEqual({ action: "release", seq: 1, version: 1 });
    });

    it("the next take uses the next seq", () => {
        session.press();
        session.release();
        session.press();
        expect(sent()[2][2]).toEqual({ action: "take", seq: 2, version: 1 });
    });

    it("ignores other events and stale takes", () => {
        session.handleEventForTest(
            new MatrixEvent({ type: "m.room.message", sender: BORIS, room_id: PTT, content: { body: "x" } }),
        );
        session.handleEventForTest(floorEvent(BORIS, "take", 1, now - 120_000));
        expect(session.view.holderId).toBeNull();
        expect(tones).toEqual([]);
    });

    it("names the speaker: the display name in the group, else the user ID", () => {
        expect(session.displayName(BORIS)).toBe("Member"); // the stub room's member
        vi.mocked(client.getRoom).mockReturnValue(null);
        expect(session.displayName(BORIS)).toBe(BORIS);
    });
});
