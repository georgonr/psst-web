/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Port of iOS ScheduleTests (Europe/Bratislava wall clock).

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import {
    type ScheduledMessage,
    defaultScheduleDate,
    nextAfter,
    occurrence,
    occurrences,
    parseDelayedList,
    resolveMode,
} from "./scheduleModel";
import { type DelayedEventsClient, ScheduledMessagesEngine } from "./scheduleEngine";

beforeAll(() => {
    vi.stubEnv("TZ", "Europe/Bratislava");
});
afterAll(() => {
    vi.unstubAllEnvs();
});

const at = (y: number, m: number, d: number, h = 9, min = 0): number => new Date(y, m - 1, d, h, min).getTime();
const wall = (ms: number): [number, number, number, number, number] => {
    const d = new Date(ms);
    return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()];
};

describe("PSST (R-2612, L2-09) schedule math", () => {
    it("daily keeps local time across spring forward", () => {
        const anchor = at(2026, 3, 27, 9);
        const all = [0, 1, 2, 3, 4].map((i) => occurrence(i, anchor, "daily")!);
        expect(all.map((t) => wall(t)[3])).toEqual([9, 9, 9, 9, 9]);
        expect(all.map((t) => wall(t)[2])).toEqual([27, 28, 29, 30, 31]);
        expect(all[2] - all[1]).toBe(23 * 3600_000);
    });

    it("daily keeps local time across fall back", () => {
        const anchor = at(2026, 10, 24, 21, 30);
        const next = occurrence(1, anchor, "daily")!;
        expect(wall(next).slice(2)).toEqual([25, 21, 30]);
        expect(next - anchor).toBe(25 * 3600_000);
    });

    it("weekly across DST", () => {
        expect(wall(occurrence(1, at(2026, 3, 22, 7, 15), "weekly")!)).toEqual([2026, 3, 29, 7, 15]);
    });

    it("monthly clamps to the month end without drift", () => {
        const days = [0, 1, 2, 3, 4].map((i) => wall(occurrence(i, at(2027, 1, 31, 8), "monthly")!));
        expect(days.map((d) => d[1])).toEqual([1, 2, 3, 4, 5]);
        expect(days.map((d) => d[2])).toEqual([31, 28, 31, 30, 31]);
        expect(days.every((d) => d[3] === 8)).toBe(true);
    });

    it("monthly in a leap year", () => {
        expect(wall(occurrence(1, at(2028, 1, 30, 12), "monthly")!)[2]).toBe(29);
        const yearLater = wall(occurrence(12, at(2028, 2, 29, 12), "monthly")!);
        expect([yearLater[1], yearLater[2]]).toEqual([2, 28]);
    });

    it("a one-off has only the anchor", () => {
        const anchor = at(2026, 12, 24, 18);
        expect(occurrence(0, anchor, "never")).toBe(anchor);
        expect(occurrence(1, anchor, "never")).toBeNull();
        expect(nextAfter(anchor, anchor, "never")).toBeNull();
        expect(nextAfter(anchor - 1, anchor, "never")?.index).toBe(0);
    });

    it("next after finds the first future occurrence", () => {
        const next = nextAfter(at(2026, 6, 15, 10), at(2026, 1, 1, 9), "daily")!;
        expect(wall(next.date)).toEqual([2026, 6, 16, 9, 0]);
        expect(occurrence(next.index, at(2026, 1, 1, 9), "daily")).toBe(next.date);
        const monthly = nextAfter(at(2026, 3, 31, 9), at(2026, 1, 31, 9), "monthly")!;
        expect([wall(monthly.date)[1], wall(monthly.date)[2], monthly.index]).toEqual([4, 30, 3]);
    });

    it("occurrences respect limit and horizon", () => {
        const anchor = at(2026, 1, 5, 9);
        expect(occurrences(2, 10, at(2026, 2, 10, 0), anchor, "weekly").map((o) => o.index)).toEqual([2, 3, 4, 5]);
        expect(occurrences(0, 3, Number.MAX_SAFE_INTEGER, anchor, "daily").length).toBe(3);
    });

    it("never uses the server for encrypted or unknown rooms", () => {
        expect(resolveMode("encrypted", true)).toBe("device");
        expect(resolveMode("unknown", true)).toBe("device");
        expect(resolveMode("notEncrypted", false)).toBe("device");
        expect(resolveMode("notEncrypted", true)).toBe("server");
    });

    it("default date is the next full hour at least ten minutes ahead", () => {
        expect(wall(defaultScheduleDate(at(2026, 5, 5, 9, 55))).slice(3)).toEqual([11, 0]);
        expect(wall(defaultScheduleDate(at(2026, 5, 5, 9, 40))).slice(3)).toEqual([10, 0]);
    });

    it("parses both MSC4140 list shapes", () => {
        expect(parseDelayedList({ delayed_events: [{ delay_id: "a" }, { delay_id: 3 }], next_batch: "n" })).toEqual({
            delayIds: ["a"],
            nextBatch: "n",
        });
        expect(parseDelayedList({ scheduled: [{ delay_id: "b" }] })).toEqual({ delayIds: ["b"], nextBatch: null });
        expect(parseDelayedList(null)).toEqual({ delayIds: [], nextBatch: null });
    });
});

class FakeDelayed implements DelayedEventsClient {
    public waiting = new Map<string, number>();
    public next = 1;
    public sentNow: string[] = [];
    public async isSupported(): Promise<boolean> {
        return true;
    }
    public async send(_roomId: string, _body: string, delayMs: number): Promise<string> {
        if (delayMs > 366 * 86_400_000) throw { errcode: "M_MAX_DELAY_EXCEEDED" };
        const id = `d${this.next++}`;
        this.waiting.set(id, delayMs);
        return id;
    }
    public async list(): Promise<string[]> {
        return [...this.waiting.keys()];
    }
    public async cancel(id: string): Promise<boolean> {
        return this.waiting.delete(id);
    }
    public async sendNow(id: string): Promise<boolean> {
        this.sentNow.push(id);
        return this.waiting.delete(id);
    }
}

function engine(now: { t: number }, delayed: FakeDelayed | null, sent: string[]): ScheduledMessagesEngine {
    let saved: ScheduledMessage[] = [];
    return new ScheduledMessagesEngine(
        "@me:psst.pro",
        {
            load: () => saved,
            save: (m) => {
                saved = m;
                return true;
            },
        },
        delayed,
        async (_roomId, body) => {
            sent.push(body);
            return true;
        },
        () => now.t,
    );
}

describe("PSST (R-2612, L2-09) scheduled messages engine", () => {
    it("device mode: sends when due, missed repeats are not sent in a burst", async () => {
        const now = { t: at(2026, 1, 1, 8) };
        const sent: string[] = [];
        const e = engine(now, null, sent);
        await e.schedule("!r:psst.pro", "R", "dobré ráno", at(2026, 1, 1, 9), "daily", "device");
        await e.tick();
        expect(sent).toEqual([]);
        now.t = at(2026, 1, 1, 9, 1);
        await e.tick();
        expect(sent).toEqual(["dobré ráno"]);
        // psst closed for three days: one message, then the next future one
        now.t = at(2026, 1, 4, 12);
        await e.tick();
        await e.tick();
        expect(sent.length).toBe(2);
        expect(wall(e.list()[0].anchor)[3]).toBe(9);
        expect(wall(occurrence(e.list()[0].nextIndex, e.list()[0].anchor, "daily")!)).toEqual([2026, 1, 5, 9, 0]);
    });

    it("device mode: a one-off is removed after sending; cancel removes", async () => {
        const now = { t: at(2026, 1, 1, 8) };
        const sent: string[] = [];
        const e = engine(now, null, sent);
        const a = await e.schedule("!r:psst.pro", "R", "raz", at(2026, 1, 1, 8, 30), "never", "device");
        const b = await e.schedule("!r:psst.pro", "R", "zrušiť", at(2026, 1, 1, 8, 30), "never", "device");
        expect(a.ok && b.ok).toBe(true);
        if (b.ok) await e.cancel(b.message.id);
        now.t = at(2026, 1, 1, 9);
        await e.tick();
        expect(sent).toEqual(["raz"]);
        expect(e.list()).toEqual([]);
    });

    it("server mode: keeps 10 occurrences on the server, tops up, cancels", async () => {
        const now = { t: at(2026, 1, 1, 8) };
        const delayed = new FakeDelayed();
        const e = engine(now, delayed, []);
        const result = await e.schedule("!r:psst.pro", "R", "týždenne", at(2026, 1, 2, 9), "weekly", "server");
        expect(result.ok).toBe(true);
        expect(delayed.waiting.size).toBe(10);
        // the server sent the first one
        const first = [...delayed.waiting.keys()][0];
        delayed.waiting.delete(first);
        now.t = at(2026, 1, 2, 10);
        await e.syncServer();
        expect(delayed.waiting.size).toBe(10);
        expect(e.list()[0].sentCount).toBe(1);
        await e.cancel(e.list()[0].id);
        expect(delayed.waiting.size).toBe(0);
        expect(e.list()).toEqual([]);
    });

    it("server mode: beyond one year is refused", async () => {
        const now = { t: at(2026, 1, 1, 8) };
        const e = engine(now, new FakeDelayed(), []);
        const result = await e.schedule("!r:psst.pro", "R", "x", at(2027, 6, 1, 9), "never", "server");
        expect(result).toEqual({ ok: false, problem: "delayTooLong" });
    });

    it("server mode: send now asks the server", async () => {
        const now = { t: at(2026, 1, 1, 8) };
        const delayed = new FakeDelayed();
        const e = engine(now, delayed, []);
        await e.schedule("!r:psst.pro", "R", "x", at(2026, 1, 2, 9), "never", "server");
        expect(await e.sendImmediately(e.list()[0].id)).toBe(true);
        expect(delayed.sentNow.length).toBe(1);
        expect(e.list()).toEqual([]);
    });
});
