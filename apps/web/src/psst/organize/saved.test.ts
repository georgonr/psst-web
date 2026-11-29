/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Checks copied from psst iOS Components/PsstOrganize/Tests/PsstOrganizeTests/SavedAndNoForwardTests.swift

import { describe, it, expect } from "vitest";

import {
    decodeSavedRecord,
    encodeSavedRecord,
    PSST_SAVED_FROM_KEY,
    type PsstSavedRecord,
    type PsstSavedSource,
    resendableContent,
    resolveSavedRoom,
    savedAttribution,
    savedMediaAttributionContent,
    savedQuoteContent,
    savedRecordWinner,
    savedRoomCreateOptions,
} from "./saved";
import { stableJson } from "../test/stableJson";

const record = (roomId: string, createdTs: number): PsstSavedRecord => ({ roomId, createdTs, version: 1 });

describe("saved messages record", () => {
    it("round-trips", () => {
        const r = record("!s:psst.pro", 1_764_000_000_000);
        expect(stableJson(encodeSavedRecord(r))).toBe(
            '{"created_ts":1764000000000,"room_id":"!s:psst.pro","version":1}',
        );
        expect(decodeSavedRecord(encodeSavedRecord(r))).toEqual(r);
    });

    it("rejects invalid records", () => {
        expect(decodeSavedRecord(undefined)).toBeNull();
        expect(decodeSavedRecord({})).toBeNull();
        expect(decodeSavedRecord({ room_id: "#alias:x" })).toBeNull();
        expect(decodeSavedRecord({ room_id: "!a:x" })?.createdTs).toBe(0);
    });

    it("lets the oldest win, then the smaller ID", () => {
        const a = record("!b:x", 100);
        const b = record("!a:x", 200);
        expect(savedRecordWinner(a, b)).toBe(a);
        expect(savedRecordWinner(b, a)).toBe(a);
        const c = record("!a:x", 100);
        expect(savedRecordWinner(a, c)).toBe(c);
        expect(savedRecordWinner(c, a)).toBe(c);
    });

    it("resolves like iOS", () => {
        const older = record("!old:x", 100);
        const newer = record("!new:x", 200);
        expect(resolveSavedRoom(null, null)).toEqual({ kind: "create" });
        expect(resolveSavedRoom(older, null)).toEqual({ kind: "use", record: older });
        expect(resolveSavedRoom(null, newer)).toEqual({ kind: "use_and_write", record: newer });
        expect(resolveSavedRoom(older, older)).toEqual({ kind: "use", record: older });
        expect(resolveSavedRoom(older, newer)).toEqual({ kind: "use", record: older });
        expect(resolveSavedRoom(newer, older)).toEqual({ kind: "use_and_write", record: older });
    });

    it("makes both devices converge", () => {
        const a = record("!a:x", 100);
        const b = record("!b:x", 150);
        for (const firstWriter of [a, b]) {
            let server: PsstSavedRecord | null = firstWriter;
            for (let i = 0; i < 3; i++) {
                for (const local of [a, b]) {
                    const resolution = resolveSavedRoom(server, local);
                    if (resolution.kind === "use_and_write") server = resolution.record;
                }
            }
            expect(server).toEqual(a);
        }
    });

    it("creates an encrypted private room", () => {
        const options = savedRoomCreateOptions({ name: "Uložené", topic: "t" });
        expect(options.preset).toBe("private_chat");
        expect(options.invite).toBeUndefined();
        expect(options.initial_state).toEqual([
            { type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } },
        ]);
    });
});

describe("saved contents", () => {
    const source: PsstSavedSource = {
        roomId: "!r:x",
        roomName: "Team",
        eventId: "$e",
        senderId: "@anna:x",
        senderName: "Anna",
        ts: 1_764_331_200_000,
    };
    const attribution = savedAttribution(source, () => "28 Nov 2026, 12:00");

    it("quotes text with a readable fallback body", () => {
        expect(attribution).toBe("Anna · Team · 28 Nov 2026, 12:00");
        const content = savedQuoteContent("Hello <b>\n\nsecond", source, attribution);
        expect(content["msgtype"]).toBe("m.text");
        expect(content["body"]).toBe("> Hello <b>\n>\n> second\n\n— Anna · Team · 28 Nov 2026, 12:00");
        expect(content["formatted_body"]).toBe(
            "<blockquote>Hello &lt;b&gt;<br><br>second</blockquote><p>— Anna · Team · 28 Nov 2026, 12:00</p>",
        );
        expect(content["format"]).toBe("org.matrix.custom.html");
        expect(content[PSST_SAVED_FROM_KEY]).toEqual({
            room_id: "!r:x",
            sender: "@anna:x",
            origin_server_ts: 1_764_331_200_000,
            event_id: "$e",
        });
    });

    it("adds a notice after media", () => {
        const content = savedMediaAttributionContent(source, attribution);
        expect(content["msgtype"]).toBe("m.notice");
        expect(content["body"]).toBe("↑ Anna · Team · 28 Nov 2026, 12:00");
    });

    it("uses the sender ID when there is no name", () => {
        expect(savedAttribution({ ...source, senderName: "" }, () => "d")).toBe("@anna:x · Team · d");
    });

    it("re-sends media without relations", () => {
        const content = resendableContent({
            "msgtype": "m.image",
            "body": "a.jpg",
            "file": { url: "mxc://x/y" },
            "m.relates_to": { rel_type: "m.thread", event_id: "$t" },
        });
        expect(content).toEqual({ msgtype: "m.image", body: "a.jpg", file: { url: "mxc://x/y" } });
    });
});
