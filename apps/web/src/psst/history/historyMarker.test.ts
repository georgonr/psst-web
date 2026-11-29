/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect } from "vitest";
import { MatrixEvent } from "matrix-js-sdk/src/matrix";

import {
    type HistoryEventSummary,
    type HistoryIndex,
    HISTORY_INDEX_MAX_ROOMS,
    batches,
    encodeIndex,
    encodeMarker,
    markerHides,
    mergeMarker,
    parseIndex,
    parseMarker,
    planRedactions,
    recordInIndex,
    redactionPermissions,
    resolveScope,
    summarizeEvent,
} from "./historyMarker";
import { PsstHistoryCutoffStore } from "./historyCutoffStore";

/** iOS HistoryClearedMarker.json (sorted keys). */
const IOS_MARKER = '{"cleared_before_event":"$abc:psst.pro","cleared_before_ts":1800000000123,"version":1}';

function sortedJSON(value: unknown): string {
    return JSON.stringify(value, (_k, v) =>
        v && typeof v === "object" && !Array.isArray(v)
            ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
            : v,
    );
}

describe("PSST (R-2612, L2-18) history marker — iOS vectors", () => {
    it("round trip byte-compatible with iOS", () => {
        const marker = { version: 1, clearedBeforeTs: 1_800_000_000_123, clearedBeforeEvent: "$abc:psst.pro" };
        expect(sortedJSON(encodeMarker(marker))).toBe(IOS_MARKER);
        expect(parseMarker(JSON.parse(IOS_MARKER))).toEqual(marker);
    });

    it("lenient decoding", () => {
        expect(parseMarker({ cleared_before_ts: 5 })).toEqual({
            version: 1,
            clearedBeforeTs: 5,
            clearedBeforeEvent: null,
        });
        expect(parseMarker({ version: 1, cleared_before_ts: "7" })?.clearedBeforeTs).toBe(7);
        expect(parseMarker({ version: 2, cleared_before_ts: 9.0, future: true })?.clearedBeforeTs).toBe(9);
        expect(parseMarker({ cleared_before_ts: 9, cleared_before_event: "x" })?.clearedBeforeEvent).toBeNull();
        expect(parseMarker({})).toBeNull();
        expect(parseMarker("not json")).toBeNull();
        expect(parseMarker(null)).toBeNull();
    });

    it("holds no content", () => {
        expect(Object.keys(encodeMarker({ version: 1, clearedBeforeTs: 1, clearedBeforeEvent: "$e" })).sort()).toEqual([
            "cleared_before_event",
            "cleared_before_ts",
            "version",
        ]);
    });

    it("the cutoff only moves forward", () => {
        const old = { version: 1, clearedBeforeTs: 100, clearedBeforeEvent: "$a" };
        const neu = { version: 1, clearedBeforeTs: 200, clearedBeforeEvent: "$b" };
        expect(mergeMarker(old, neu)).toBe(neu);
        expect(mergeMarker(neu, old)).toBe(neu);
        expect(mergeMarker(neu, null)).toBe(neu);
    });

    it("hides at or before the cutoff and the cutoff event itself", () => {
        const m = { version: 1, clearedBeforeTs: 100, clearedBeforeEvent: "$cut" };
        expect(markerHides(m, 100, "$x")).toBe(true);
        expect(markerHides(m, 99)).toBe(true);
        expect(markerHides(m, 101, "$x")).toBe(false);
        expect(markerHides(m, 500, "$cut")).toBe(true);
        expect(markerHides(null, 1)).toBe(false);
    });

    it("index round trip and limit", () => {
        let index: HistoryIndex = {};
        const first = recordInIndex(index, "!a:psst.pro", {
            version: 1,
            clearedBeforeTs: 10,
            clearedBeforeEvent: "$x",
        });
        index = first!;
        expect(
            recordInIndex(index, "!a:psst.pro", { version: 1, clearedBeforeTs: 5, clearedBeforeEvent: null }),
        ).toBeNull();
        index = recordInIndex(index, "!b:psst.pro", { version: 1, clearedBeforeTs: 20, clearedBeforeEvent: null })!;
        expect(parseIndex(encodeIndex(index))).toEqual(index);
        expect(
            Object.keys(
                parseIndex(JSON.parse('{"rooms":{"notaroom":{"cleared_before_ts":1},"!c:x":{"cleared_before_ts":2}}}')),
            ),
        ).toEqual(["!c:x"]);
        // iOS index entry shape
        expect(sortedJSON(encodeIndex({ "!a:psst.pro": index["!a:psst.pro"] }))).toBe(
            '{"rooms":{"!a:psst.pro":{"cleared_before_event":"$x","cleared_before_ts":10,"version":1}},"version":1}',
        );

        const big: HistoryIndex = {};
        for (let i = 0; i < HISTORY_INDEX_MAX_ROOMS + 50; i++) {
            big[`!r${i}:psst.pro`] = { version: 1, clearedBeforeTs: i, clearedBeforeEvent: `$e${i}:psst.pro` };
        }
        const encoded = encodeIndex(big);
        const parsed = parseIndex(encoded);
        expect(Object.keys(parsed).length).toBe(HISTORY_INDEX_MAX_ROOMS);
        expect(parsed["!r0:psst.pro"]).toBeUndefined();
        expect(JSON.stringify(encoded).length).toBeLessThan(64 * 1024);
    });
});

describe("PSST (R-2612, L2-18) redaction permissions and planning", () => {
    const me = "@ja:psst.pro";

    it("power levels", () => {
        const both = redactionPermissions(
            { users: { [me]: 100, "@mama:psst.pro": 100 }, redact: 50, events_default: 0 },
            me,
        );
        expect(both.canRedactOwn && both.canRedactOthers).toBe(true);
        expect(resolveScope(both, true).others).toEqual({ kind: "included" });

        const plain = redactionPermissions({ users: { "@mama:psst.pro": 100 }, users_default: 0 }, me);
        expect(plain.canRedactOwn).toBe(true);
        expect(plain.canRedactOthers).toBe(false);
        expect(resolveScope(plain, true).others).toEqual({ kind: "notPermitted", ownLevel: 0, requiredLevel: 50 });

        expect(redactionPermissions({ redact: 0 }, me).canRedactOthers).toBe(true);
        const strict = redactionPermissions({ events: { "m.room.redaction": 10 } }, me);
        expect(strict.canRedactOwn || strict.canRedactOthers).toBe(false);
        expect(resolveScope(strict, true).ownMessages).toBe(false);
        expect(redactionPermissions({ events_default: "20", users_default: 10 }, me).canRedactOwn).toBe(false);
        expect(redactionPermissions({ users_default: 50 }, me).canRedactOthers).toBe(true);

        expect(redactionPermissions({ users: {}, redact: 100 }, me, new Set([me])).canRedactOthers).toBe(true);
        expect(redactionPermissions(null, me, new Set([me])).canRedactOthers).toBe(true);
        expect(redactionPermissions(null, me).canRedactOthers).toBe(false);

        const admin = { canRedactOwn: true, canRedactOthers: true, ownLevel: 100, redactLevel: 50 };
        expect(resolveScope(admin, false).others).toEqual({ kind: "notOneToOne" });
    });

    const ev = (eventId: string, sender: string, extra: Partial<HistoryEventSummary> = {}): HistoryEventSummary => ({
        eventId,
        sender,
        type: "m.room.encrypted",
        isState: false,
        isRedacted: false,
        ts: 10,
        ...extra,
    });
    const events = [
        ev("$new", me, { ts: 999 }),
        ev("$mine", me),
        ev("$theirs", "@mama:psst.pro"),
        ev("$member", me, { type: "m.room.member", isState: true }),
        ev("$redaction", me, { type: "m.room.redaction" }),
        ev("$gone", "@mama:psst.pro", { isRedacted: true }),
        ev("$reaction", "@mama:psst.pro", { type: "m.reaction" }),
        ev("$mine", me),
    ];

    it("plans like iOS", () => {
        expect(
            planRedactions(
                events,
                me,
                { ownMessages: true, others: { kind: "notPermitted", ownLevel: 0, requiredLevel: 50 } },
                100,
            ),
        ).toEqual(["$mine"]);
        expect(planRedactions(events, me, { ownMessages: true, others: { kind: "included" } }, 100)).toEqual([
            "$mine",
            "$theirs",
            "$reaction",
        ]);
        expect(planRedactions(events, me, { ownMessages: false, others: { kind: "notOneToOne" } }, 100)).toEqual([]);
    });

    it("batches of 20", () => {
        const ids = Array.from({ length: 45 }, (_, i) => `$e${i}`);
        expect(batches(ids, 20).map((b) => b.length)).toEqual([20, 20, 5]);
        expect(batches(ids, 20).flat()).toEqual(ids);
        expect(batches([], 20)).toEqual([]);
    });

    it("parses /messages chunk events", () => {
        expect(
            summarizeEvent({
                event_id: "$x",
                sender: me,
                type: "m.room.encrypted",
                origin_server_ts: 1_800_000_000_000,
                content: { algorithm: "m.megolm.v1.aes-sha2", ciphertext: "…" },
            }),
        ).toEqual({
            eventId: "$x",
            sender: me,
            type: "m.room.encrypted",
            isState: false,
            isRedacted: false,
            ts: 1_800_000_000_000,
        });
        expect(
            summarizeEvent({
                event_id: "$y",
                sender: me,
                type: "m.room.encrypted",
                origin_server_ts: 1,
                content: {},
                unsigned: { redacted_because: { type: "m.room.redaction" } },
            })?.isRedacted,
        ).toBe(true);
        expect(
            summarizeEvent({ event_id: "$z", sender: me, type: "m.room.name", state_key: "", content: { name: "x" } })
                ?.isState,
        ).toBe(true);
        expect(summarizeEvent({ sender: me })).toBeNull();
    });
});

describe("PSST (R-2612, L2-18) cutoff store", () => {
    const mk = (id: string, ts: number, roomId = "!r:psst.pro"): MatrixEvent =>
        new MatrixEvent({
            event_id: id,
            room_id: roomId,
            type: "m.room.message",
            sender: "@a:psst.pro",
            origin_server_ts: ts,
            content: { body: "x" },
        });

    it("applies only newer cutoffs, persists, hides the timeline before it", () => {
        const store = new PsstHistoryCutoffStore();
        store.configure("@me:psst.pro");
        store.reset();
        expect(store.apply("!r:psst.pro", { version: 1, clearedBeforeTs: 100, clearedBeforeEvent: "$cut" })).toBe(true);
        expect(store.apply("!r:psst.pro", { version: 1, clearedBeforeTs: 50, clearedBeforeEvent: null })).toBe(false);
        expect(store.hides(mk("$old", 90))).toBe(true);
        expect(store.hides(mk("$cut", 100))).toBe(true);
        expect(store.hides(mk("$new", 101))).toBe(false);
        expect(store.hides(mk("$other", 1, "!other:psst.pro"))).toBe(false);
        expect(store.hides(mk("~local", 1))).toBe(false); // local echo, not sent yet

        const again = new PsstHistoryCutoffStore();
        again.configure("@me:psst.pro");
        expect(again.marker("!r:psst.pro")?.clearedBeforeTs).toBe(100);
        again.configure("@other:psst.pro");
        expect(again.marker("!r:psst.pro")).toBeNull();
        store.reset();
        store.destroy();
        again.destroy();
    });
});
