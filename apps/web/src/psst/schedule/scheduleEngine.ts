/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-09): sends scheduled messages and keeps the server side (MSC4140) in sync — port of iOS
 * ScheduledMessagesEngine. Device mode: every 20 s while psst runs, what is due goes out through the normal
 * (end-to-end encrypted) send path; occurrences missed while psst was closed are not sent in a burst — the overdue one
 * goes out once, then the next future one follows. Server mode: one delayed event per occurrence.
 */

import { TypedEventEmitter } from "matrix-js-sdk/src/matrix";

import {
    type ScheduleProblem,
    type ScheduleRepeat,
    type ScheduleMode,
    type ScheduledMessage,
    MAXIMUM_DELAY_MS,
    REPEATS_AHEAD,
    dueMessages,
    nextAfter,
    nextDate,
    occurrence,
    occurrences,
} from "./scheduleModel";

export interface DelayedEventsClient {
    isSupported(): Promise<boolean>;
    /** Returns the delay_id; throws `{errcode}` objects / MatrixError on failure. */
    send(roomId: string, body: string, delayMs: number): Promise<string>;
    /** All delay IDs the server still holds (null = the list could not be read). */
    list(): Promise<string[] | null>;
    cancel(delayId: string): Promise<boolean>;
    sendNow(delayId: string): Promise<boolean>;
}

export interface ScheduleStorage {
    load(): ScheduledMessage[];
    save(messages: ScheduledMessage[]): boolean;
}

export const SCHEDULE_CHANGED = "psst_schedule_changed";

export const FOREGROUND_INTERVAL_MS = 20_000;
export const SERVER_SYNC_INTERVAL_MS = 300_000;

function newId(): string {
    return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export class ScheduledMessagesEngine extends TypedEventEmitter<
    typeof SCHEDULE_CHANGED,
    { [SCHEDULE_CHANGED]: () => void }
> {
    private messages: ScheduledMessage[];
    private isTicking = false;
    private lastServerSync: number | null = null;
    private serverSupport: boolean | null = null;
    private timer: number | null = null;

    public constructor(
        public readonly accountId: string,
        private readonly storage: ScheduleStorage,
        private readonly delayed: DelayedEventsClient | null,
        private readonly sendNowFn: (roomId: string, body: string) => Promise<boolean>,
        private readonly now: () => number = () => Date.now(),
    ) {
        super();
        this.messages = storage.load().filter((m) => m.accountId === accountId);
    }

    public list(roomId?: string): ScheduledMessage[] {
        return this.messages
            .filter((m) => !roomId || m.roomId === roomId)
            .sort((a, b) => (nextDate(a) ?? Infinity) - (nextDate(b) ?? Infinity));
    }

    public async serverSupportsDelayedEvents(): Promise<boolean> {
        if (this.serverSupport !== null) return this.serverSupport;
        if (!this.delayed) return false;
        this.serverSupport = await this.delayed.isSupported().catch(() => false);
        return this.serverSupport;
    }

    // ------------------------------------------------------------------------------------------ scheduling

    public async schedule(
        roomId: string,
        roomName: string,
        body: string,
        date: number,
        rule: ScheduleRepeat,
        mode: ScheduleMode,
    ): Promise<{ ok: true; message: ScheduledMessage } | { ok: false; problem: ScheduleProblem }> {
        const message: ScheduledMessage = {
            id: newId(),
            accountId: this.accountId,
            roomId,
            roomName,
            body,
            anchor: date,
            repeatRule: rule,
            mode,
            nextIndex: 0,
            serverDelays: [],
            nextServerIndex: 0,
            createdAt: this.now(),
            lastSentAt: null,
            sentCount: 0,
            problem: null,
        };
        return this.activate(message);
    }

    /** Changes text, date and repeat. Server mode: the waiting delayed events are cancelled and created again. */
    public async update(
        id: string,
        body: string,
        date: number,
        rule: ScheduleRepeat,
    ): Promise<{ ok: true; message: ScheduledMessage } | { ok: false; problem: ScheduleProblem }> {
        const old = this.messages.find((m) => m.id === id);
        if (!old) return { ok: false, problem: "sendFailed" };
        if (old.mode === "server") await this.cancelServerDelays(old);
        return this.activate({
            ...old,
            body,
            anchor: date,
            repeatRule: rule,
            nextIndex: 0,
            serverDelays: [],
            nextServerIndex: 0,
            problem: null,
        });
    }

    public async cancel(id: string): Promise<void> {
        const message = this.messages.find((m) => m.id === id);
        if (!message) return;
        if (message.mode === "server") await this.cancelServerDelays(message);
        this.remove(id);
    }

    /** "Send now": device mode sends the next occurrence now; server mode asks the server to send the next one now. */
    public async sendImmediately(id: string): Promise<boolean> {
        const message = this.messages.find((m) => m.id === id);
        if (!message) return false;
        if (message.mode === "device") return this.sendDevice(message, this.now());
        const first = [...message.serverDelays].sort((a, b) => a.date - b.date)[0];
        if (!this.delayed || !first) return false;
        if (!(await this.delayed.sendNow(first.delayId))) return false;
        await this.finishServer({
            ...message,
            serverDelays: message.serverDelays.filter((d) => d.delayId !== first.delayId),
            sentCount: message.sentCount + 1,
            lastSentAt: this.now(),
        });
        return true;
    }

    // ------------------------------------------------------------------------------------------ running

    public start(): void {
        if (this.timer !== null) return;
        this.timer = window.setInterval(() => void this.tick(), FOREGROUND_INTERVAL_MS);
        void this.tick(true);
    }

    public stop(): void {
        if (this.timer !== null) window.clearInterval(this.timer);
        this.timer = null;
    }

    public async tick(forceServerSync = false): Promise<void> {
        if (this.isTicking) return;
        this.isTicking = true;
        try {
            const current = this.now();
            for (const message of dueMessages(this.messages, current)) {
                await this.sendDevice(message, current);
            }
            if (
                forceServerSync ||
                this.lastServerSync === null ||
                current - this.lastServerSync >= SERVER_SYNC_INTERVAL_MS
            ) {
                await this.syncServer();
            }
        } finally {
            this.isTicking = false;
        }
    }

    /** Reconciles server-mode messages with the server's list of delayed events and tops up repeats. */
    public async syncServer(): Promise<void> {
        const serverMessages = this.messages.filter((m) => m.mode === "server");
        if (!this.delayed || serverMessages.length === 0) return;
        const waitingIds = await this.delayed.list();
        if (!waitingIds) return;
        this.lastServerSync = this.now();
        const waiting = new Set(waitingIds);
        const current = this.now();
        for (const message of serverMessages) {
            const gone = message.serverDelays.filter((d) => !waiting.has(d.delayId));
            let sentCount = message.sentCount;
            let lastSentAt = message.lastSentAt;
            // A delayed event that disappeared after its date was sent by the server; earlier = cancelled elsewhere.
            for (const d of gone) {
                if (d.date <= current + 60_000) {
                    sentCount++;
                    lastSentAt = Math.max(lastSentAt ?? 0, d.date);
                }
            }
            await this.finishServer({
                ...message,
                serverDelays: message.serverDelays.filter((d) => waiting.has(d.delayId)),
                sentCount,
                lastSentAt,
            });
        }
    }

    // ------------------------------------------------------------------------------------------ private

    private async activate(
        message: ScheduledMessage,
    ): Promise<{ ok: true; message: ScheduledMessage } | { ok: false; problem: ScheduleProblem }> {
        if (message.mode === "device") {
            // A date in the past goes out with the next tick.
            if (!this.upsert(message)) return { ok: false, problem: "sendFailed" };
            return { ok: true, message };
        }
        const m = { ...message, serverDelays: [...message.serverDelays] };
        const problem = await this.topUp(m);
        if (problem && m.serverDelays.length === 0) return { ok: false, problem };
        m.problem = problem;
        this.upsert(m);
        return { ok: true, message: m };
    }

    /** Creates delayed events until the message has enough waiting occurrences. Mutates `m`. */
    private async topUp(m: ScheduledMessage): Promise<ScheduleProblem | null> {
        if (!this.delayed) return "serverRejected";
        const current = this.now();
        const wanted = (m.repeatRule === "never" ? 1 : REPEATS_AHEAD) - m.serverDelays.length;
        if (wanted <= 0) return null;
        const limit = current + MAXIMUM_DELAY_MS;
        // Skip occurrences that are already (almost) due — the server needs a positive delay.
        let fromIndex = m.nextServerIndex;
        for (;;) {
            const date = occurrence(fromIndex, m.anchor, m.repeatRule);
            if (date === null || date > current + 5000 || m.repeatRule === "never") break;
            fromIndex++;
        }
        const list = occurrences(fromIndex, wanted, limit, m.anchor, m.repeatRule);
        for (const occ of list) {
            const delay = Math.max(1000, occ.date - current);
            try {
                const delayId = await this.delayed.send(m.roomId, m.body, delay);
                m.serverDelays.push({ delayId, index: occ.index, date: occ.date });
                m.nextServerIndex = occ.index + 1;
            } catch (e) {
                const errcode = (e as { errcode?: string } | null)?.errcode ?? "";
                return errcode.includes("MAX_DELAY") ? "delayTooLong" : "serverRejected";
            }
        }
        if (list.length === 0 && m.serverDelays.length === 0 && m.nextServerIndex === 0) return "delayTooLong";
        return null;
    }

    private async finishServer(message: ScheduledMessage): Promise<void> {
        const m = { ...message, serverDelays: [...message.serverDelays] };
        if (m.repeatRule !== "never") m.problem = await this.topUp(m);
        if (m.serverDelays.length === 0 && m.problem === null) this.remove(m.id);
        else this.upsert(m);
    }

    private async cancelServerDelays(message: ScheduledMessage): Promise<void> {
        if (!this.delayed) return;
        for (const d of message.serverDelays) await this.delayed.cancel(d.delayId).catch(() => false);
    }

    private async sendDevice(message: ScheduledMessage, at: number): Promise<boolean> {
        const sent = await this.sendNowFn(message.roomId, message.body).catch(() => false);
        if (!sent) {
            this.upsert({ ...message, problem: "sendFailed" });
            return false;
        }
        const following = nextAfter(at, message.anchor, message.repeatRule)?.index ?? 0;
        const nextIndex = Math.max(message.nextIndex + 1, following);
        const next = occurrence(nextIndex, message.anchor, message.repeatRule);
        if (next === null) {
            this.remove(message.id);
        } else {
            this.upsert({
                ...message,
                nextIndex,
                sentCount: message.sentCount + 1,
                lastSentAt: at,
                problem: null,
            });
        }
        return true;
    }

    private upsert(message: ScheduledMessage): boolean {
        const others = this.messages.filter((m) => m.id !== message.id);
        this.messages = [...others, message];
        const ok = this.storage.save(this.messages);
        this.emit(SCHEDULE_CHANGED);
        return ok;
    }

    private remove(id: string): void {
        this.messages = this.messages.filter((m) => m.id !== id);
        this.storage.save(this.messages);
        this.emit(SCHEDULE_CHANGED);
    }
}
