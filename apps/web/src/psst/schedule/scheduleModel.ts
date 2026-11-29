/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-09): scheduled and repeating messages — model and scheduling math (port of iOS ScheduleModel).
 *
 * Occurrence n is always computed from the first date (the anchor), never from the previous occurrence: a monthly
 * message on the 31st goes out on Feb 28/29 and again on Mar 31; a daily message at 09:00 stays at 09:00 local time
 * across daylight saving changes.
 *
 * Modes: an end-to-end encrypted room ("device") keeps the text on this device until psst sends it through the
 * normal encrypted path — only while psst (web tab or desktop app) runs. An unencrypted room ("server") hands every
 * occurrence to the server as an MSC4140 delayed event (Synapse `org.matrix.msc4140`, max 366 days); repeats keep
 * the next 10 occurrences on the server and are topped up while psst runs. Unknown encryption counts as encrypted.
 */

export type ScheduleRepeat = "never" | "daily" | "weekly" | "monthly";
export type ScheduleMode = "device" | "server";
export type RoomEncryption = "encrypted" | "notEncrypted" | "unknown";
export type ScheduleProblem = "sendFailed" | "serverRejected" | "delayTooLong";

export const SCHEDULE_REPEATS: ScheduleRepeat[] = ["never", "daily", "weekly", "monthly"];
export const MSC4140_FEATURE = "org.matrix.msc4140";
/** The longest delay psst asks for (the psst server allows `max_event_delay_duration` = 366 days). */
export const MAXIMUM_DELAY_MS = 365 * 86_400_000;
/** How many future occurrences of a repeating message are kept on the server. */
export const REPEATS_AHEAD = 10;

export interface ServerDelay {
    delayId: string;
    index: number;
    /** ms since 1970 */
    date: number;
}

export interface ScheduledMessage {
    id: string;
    accountId: string;
    roomId: string;
    roomName: string;
    body: string;
    /** First send date (ms); repeats are computed from it. */
    anchor: number;
    repeatRule: ScheduleRepeat;
    mode: ScheduleMode;
    /** Device mode: index of the next occurrence still to send. */
    nextIndex: number;
    /** Server mode: delayed events waiting on the server. */
    serverDelays: ServerDelay[];
    /** Server mode: the next occurrence index not yet handed to the server. */
    nextServerIndex: number;
    createdAt: number;
    lastSentAt: number | null;
    sentCount: number;
    problem: ScheduleProblem | null;
}

export function resolveMode(encryption: RoomEncryption, serverSupportsDelayedEvents: boolean): ScheduleMode {
    return encryption === "notEncrypted" && serverSupportsDelayedEvents ? "server" : "device";
}

function addDays(anchor: Date, days: number): Date {
    const d = new Date(anchor.getTime());
    d.setDate(d.getDate() + days); // local calendar: keeps the wall clock time across DST
    return d;
}

function addMonthsClamped(anchor: Date, months: number): Date {
    const year = anchor.getFullYear();
    const month = anchor.getMonth() + months;
    const targetYear = year + Math.floor(month / 12);
    const targetMonth = ((month % 12) + 12) % 12;
    const lastDay = new Date(targetYear, targetMonth + 1, 0).getDate();
    return new Date(
        targetYear,
        targetMonth,
        Math.min(anchor.getDate(), lastDay),
        anchor.getHours(),
        anchor.getMinutes(),
        anchor.getSeconds(),
        anchor.getMilliseconds(),
    );
}

/** Occurrence `index` (0 = the anchor) as ms, null for index > 0 of a one-off message. */
export function occurrence(index: number, anchor: number, rule: ScheduleRepeat): number | null {
    if (index < 0) return null;
    if (index === 0) return anchor;
    const a = new Date(anchor);
    switch (rule) {
        case "never":
            return null;
        case "daily":
            return addDays(a, index).getTime();
        case "weekly":
            return addDays(a, 7 * index).getTime();
        case "monthly":
            return addMonthsClamped(a, index).getTime();
    }
}

/** The first occurrence strictly after `date`, with its index (null when a one-off message lies in the past). */
export function nextAfter(date: number, anchor: number, rule: ScheduleRepeat): { index: number; date: number } | null {
    if (anchor > date) return { index: 0, date: anchor };
    if (rule === "never") return null;
    const period = rule === "daily" ? 86_400_000 : rule === "weekly" ? 7 * 86_400_000 : 28 * 86_400_000;
    let index = Math.max(1, Math.floor((date - anchor) / period) - 2);
    for (;;) {
        const candidate = occurrence(index, anchor, rule);
        if (candidate === null) return null;
        if (candidate > date) return { index, date: candidate };
        index++;
    }
}

/** Up to `limit` occurrences from index `fromIndex` on, not later than `notAfter`. */
export function occurrences(
    fromIndex: number,
    limit: number,
    notAfter: number,
    anchor: number,
    rule: ScheduleRepeat,
): Array<{ index: number; date: number }> {
    const out: Array<{ index: number; date: number }> = [];
    let index = fromIndex;
    while (out.length < limit) {
        const date = occurrence(index, anchor, rule);
        if (date === null || date > notAfter) break;
        out.push({ index, date });
        index++;
    }
    return out;
}

export function nextDate(message: ScheduledMessage): number | null {
    if (message.mode === "device") return occurrence(message.nextIndex, message.anchor, message.repeatRule);
    if (message.serverDelays.length === 0) return null;
    return Math.min(...message.serverDelays.map((d) => d.date));
}

/** Messages whose next device-mode occurrence is due. */
export function dueMessages(messages: ScheduledMessage[], now: number): ScheduledMessage[] {
    return messages.filter((m) => {
        if (m.mode !== "device") return false;
        const date = nextDate(m);
        return date !== null && date <= now;
    });
}

/** Parses the MSC4140 list answer (original `delayed_events` and the later `scheduled` shape). */
export function parseDelayedList(response: unknown): { delayIds: string[]; nextBatch: string | null } {
    const r = (response ?? {}) as Record<string, unknown>;
    const raw = Array.isArray(r["delayed_events"]) ? r["delayed_events"] : r["scheduled"];
    const delayIds = Array.isArray(raw)
        ? raw
              .map((e) => (e as Record<string, unknown>)?.["delay_id"])
              .filter((id): id is string => typeof id === "string")
        : [];
    return { delayIds, nextBatch: typeof r["next_batch"] === "string" ? r["next_batch"] : null };
}

export function textContent(body: string): { msgtype: "m.text"; body: string } {
    return { msgtype: "m.text", body };
}

/** The proposed send time: the next full hour at least ten minutes ahead (09:55 → 11:00), local time. */
export function defaultScheduleDate(now: number): number {
    const d = new Date(now + 10 * 60_000);
    if (d.getMinutes() !== 0 || d.getSeconds() !== 0 || d.getMilliseconds() !== 0) {
        d.setMinutes(0, 0, 0);
        d.setHours(d.getHours() + 1);
    }
    return d.getTime();
}
