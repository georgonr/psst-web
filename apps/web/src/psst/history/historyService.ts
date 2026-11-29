/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-18): the two clears, like iOS `HistoryClearService`.
 *
 * Only for me: cutoff = the room's newest event (server timestamp) → room account data marker + index entry →
 * applied here (timeline, room list preview, psst search hide / drop it). Other devices learn it through sync
 * (web/desktop read the room account data directly; iOS reads the index at start and the room marker on open).
 * For everyone: the same marker first, then every event before the cutoff that may be redacted (planner + power
 * levels) is redacted, newest first, in batches of 20 with a pause; HTTP 429 waits `retry_after_ms`. The job is kept
 * in localStorage (room ID, cutoff, scope — no content), so a clear interrupted by closing psst continues at the
 * next start.
 */

import {
    type MatrixClient,
    type MatrixEvent,
    type Room,
    ClientEvent,
    Direction,
    EventType,
    MatrixError,
    RoomEvent,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import {
    HISTORY_CLEARED_INDEX_TYPE,
    HISTORY_CLEARED_TYPE,
    HISTORY_MARKER_VERSION,
    type HistoryClearedMarker,
    type HistoryEventSummary,
    type RedactionScope,
    batches,
    encodeIndex,
    encodeMarker,
    mergeMarker,
    parseIndex,
    parseMarker,
    planRedactions,
    recordInIndex,
    redactionPermissions,
    resolveScope,
    summarizeEvent,
} from "./historyMarker";
import { HISTORY_CUTOFF_ADVANCED, PsstHistoryCutoffStore } from "./historyCutoffStore";
import {
    fetchAccountData,
    fetchRoomAccountData,
    putAccountData,
    putRoomAccountData,
    readJSON,
    retryAfterMs,
    sleep,
    syncedAccountData,
    writeJSON,
} from "../common/matrixRaw";
import PlatformPeg from "../../PlatformPeg";
import DMRoomMap from "../../utils/DMRoomMap";

export class HistoryClearError extends Error {
    public constructor(
        public readonly kind: "offline" | "server",
        message: string,
    ) {
        super(message);
    }
}

export interface RedactionProgress {
    phase: "scanning" | "redacting" | "waiting" | "finished";
    seen: number;
    total: number;
    done: number;
    failed: number;
    waitSeconds?: number;
}

interface RedactionJob {
    roomId: string;
    cutoff: number;
    includeOthers: boolean;
    ownMessages: boolean;
}

const BATCH_PAUSE_MS = 1000;
const PAGE_SIZE = 100;

function toClearError(e: unknown): HistoryClearError {
    if (e instanceof HistoryClearError) return e;
    if (e instanceof MatrixError && e.httpStatus) {
        return new HistoryClearError("server", e.errcode || String(e.httpStatus));
    }
    return new HistoryClearError("offline", e instanceof Error ? e.message : String(e));
}

/** Runs a request, waiting and retrying when the server answers 429 (up to 10 times). */
async function retrying<T>(operation: () => Promise<T>, onWait?: (seconds: number) => void): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await operation();
        } catch (e) {
            const wait = retryAfterMs(e);
            if (wait === null || attempt >= 10) throw e;
            onWait?.(Math.ceil(wait / 1000));
            await sleep(wait);
        }
    }
}

export class PsstHistoryService {
    private readonly store = PsstHistoryCutoffStore.instance;
    private readonly jobsKey: string;
    private stopped = false;

    public constructor(private readonly client: MatrixClient) {
        this.jobsKey = `psst_history_jobs:${client.getSafeUserId()}`;
    }

    // ------------------------------------------------------------------------------------------ permissions

    /** Who may redact what here (from the js-sdk power levels, incl. room v12 creators). */
    public scopeFor(room: Room): RedactionScope {
        const me = this.client.getSafeUserId();
        const state = room.currentState;
        const content = state.getStateEvents(EventType.RoomPowerLevels, "")?.getContent() ?? null;
        const creator = state.getStateEvents(EventType.RoomCreate, "")?.getSender();
        let permissions = redactionPermissions(content, me, new Set(creator && !content ? [creator] : []));
        if (content) {
            // The js-sdk member power level already knows room v12 (MSC4289) creators (Infinity).
            const own = room.getMember(me)?.powerLevel;
            if (typeof own === "number") {
                const events = (content["events"] as Record<string, unknown> | undefined) ?? {};
                const eventsDefault = typeof content["events_default"] === "number" ? content["events_default"] : 0;
                const sendLevel: number =
                    typeof events["m.room.redaction"] === "number" ? events["m.room.redaction"] : eventsDefault;
                permissions = {
                    canRedactOwn: own >= sendLevel,
                    canRedactOthers: own >= sendLevel && own >= permissions.redactLevel,
                    ownLevel: Number.isFinite(own) ? own : 100,
                    redactLevel: permissions.redactLevel,
                };
            }
        }
        return resolveScope(permissions, this.isOneToOne(room));
    }

    public isOneToOne(room: Room): boolean {
        return !!DMRoomMap.shared()?.getUserIdForRoomId(room.roomId) && room.getJoinedMemberCount() <= 2;
    }

    // ------------------------------------------------------------------------------------------ markers

    /** Only for me. Returns the marker that was set. */
    public async clearForMe(roomId: string): Promise<HistoryClearedMarker> {
        let latest: HistoryEventSummary | null = null;
        try {
            const response = await retrying(() =>
                this.client.createMessagesRequest(roomId, null, 1, Direction.Backward),
            );
            const first = response.chunk?.[0];
            latest = first ? summarizeEvent(first as unknown as Record<string, unknown>) : null;
        } catch (e) {
            throw toClearError(e);
        }
        const marker: HistoryClearedMarker = {
            version: HISTORY_MARKER_VERSION,
            clearedBeforeTs: latest?.ts ?? Date.now(),
            clearedBeforeEvent: latest?.eventId ?? null,
        };
        await this.publish(roomId, marker);
        return marker;
    }

    /** Writes the marker (room account data, then the index) and applies it here. */
    public async publish(roomId: string, marker: HistoryClearedMarker): Promise<void> {
        try {
            const existing = await fetchRoomAccountData(this.client, roomId, HISTORY_CLEARED_TYPE);
            const merged = mergeMarker(marker, existing.kind === "content" ? parseMarker(existing.content) : null);
            await retrying(() => putRoomAccountData(this.client, roomId, HISTORY_CLEARED_TYPE, encodeMarker(merged)));
            this.store.apply(roomId, merged);
            // The index is only a hint for other devices: a failure here doesn't undo the clear.
            const index = await fetchAccountData(this.client, HISTORY_CLEARED_INDEX_TYPE);
            if (index.kind !== "failed") {
                const updated = recordInIndex(
                    index.kind === "content" ? parseIndex(index.content) : {},
                    roomId,
                    merged,
                );
                if (updated) {
                    await retrying(() =>
                        putAccountData(this.client, HISTORY_CLEARED_INDEX_TYPE, encodeIndex(updated)),
                    ).catch((e) => logger.warn("PSST (L2-18): updating the history index failed", e));
                }
            }
        } catch (e) {
            throw toClearError(e);
        }
    }

    /** Applies every marker this client knows from sync (room account data + index). */
    public applySynced(): void {
        for (const room of this.client.getRooms()) this.applyRoomAccountData(room);
        const index = parseIndex(syncedAccountData(this.client, HISTORY_CLEARED_INDEX_TYPE));
        for (const [roomId, marker] of Object.entries(index)) this.store.apply(roomId, marker);
    }

    private applyRoomAccountData(room: Room): void {
        const event = room.getAccountData(HISTORY_CLEARED_TYPE);
        const marker = parseMarker(event?.getContent());
        if (marker) this.store.apply(room.roomId, marker);
    }

    // ------------------------------------------------------------------------------------------ for everyone

    public async clearForEveryone(
        room: Room,
        scope: RedactionScope,
        progress: (p: RedactionProgress) => void,
    ): Promise<RedactionProgress> {
        const marker = await this.clearForMe(room.roomId);
        const job: RedactionJob = {
            roomId: room.roomId,
            cutoff: marker.clearedBeforeTs,
            includeOthers: scope.others.kind === "included",
            ownMessages: scope.ownMessages,
        };
        this.saveJob(job);
        return this.run(job, progress);
    }

    /** Runs (or resumes) a job until every planned redaction was sent. */
    public async run(job: RedactionJob, progress: (p: RedactionProgress) => void): Promise<RedactionProgress> {
        const me = this.client.getSafeUserId();
        const scope: RedactionScope = {
            ownMessages: job.ownMessages,
            others: job.includeOthers ? { kind: "included" } : { kind: "notOneToOne" },
        };
        const state: RedactionProgress = { phase: "scanning", seen: 0, total: 0, done: 0, failed: 0 };
        const report = (): void => progress({ ...state });
        report();

        // 1. Collect the events to redact (envelopes only), newest first.
        const planned: string[] = [];
        const seenIds = new Set<string>();
        let from: string | null = null;
        do {
            if (this.stopped) throw new HistoryClearError("offline", "stopped");
            let page;
            try {
                page = await retrying(
                    () => this.client.createMessagesRequest(job.roomId, from, PAGE_SIZE, Direction.Backward),
                    (seconds) => progress({ ...state, phase: "waiting", waitSeconds: seconds }),
                );
            } catch (e) {
                throw toClearError(e);
            }
            const events = (page.chunk ?? [])
                .map((e) => summarizeEvent(e as unknown as Record<string, unknown>))
                .filter((e): e is HistoryEventSummary => e !== null);
            state.seen += events.length;
            for (const id of planRedactions(events, me, scope, job.cutoff)) {
                if (!seenIds.has(id)) {
                    seenIds.add(id);
                    planned.push(id);
                }
            }
            report();
            from = events.length > 0 && page.end && page.end !== from ? page.end : null;
        } while (from);

        // 2. Redact in batches.
        state.phase = "redacting";
        state.total = planned.length;
        report();
        const all = batches(planned);
        for (let b = 0; b < all.length; b++) {
            if (b > 0) await sleep(BATCH_PAUSE_MS);
            for (const eventId of all[b]) {
                if (this.stopped) throw new HistoryClearError("offline", "stopped");
                try {
                    await retrying(
                        () => this.client.redactEvent(job.roomId, eventId),
                        (seconds) => progress({ ...state, phase: "waiting", waitSeconds: seconds }),
                    );
                    state.done++;
                } catch (e) {
                    if (e instanceof MatrixError && e.httpStatus === 404) state.done++;
                    else if (e instanceof MatrixError && e.httpStatus) state.failed++;
                    else throw toClearError(e);
                }
                state.phase = "redacting";
                report();
            }
        }
        this.removeJob(job.roomId);
        state.phase = "finished";
        report();
        return { ...state };
    }

    // ------------------------------------------------------------------------------------------ jobs

    private jobs(): Record<string, RedactionJob> {
        return readJSON<Record<string, RedactionJob>>(this.jobsKey) ?? {};
    }

    private saveJob(job: RedactionJob): void {
        writeJSON(this.jobsKey, { ...this.jobs(), [job.roomId]: job });
    }

    private removeJob(roomId: string): void {
        const jobs = this.jobs();
        delete jobs[roomId];
        writeJSON(this.jobsKey, Object.keys(jobs).length ? jobs : null);
    }

    public resumePendingJobs(): void {
        for (const job of Object.values(this.jobs())) {
            void this.run(job, () => {}).catch((e) => logger.warn("PSST (L2-18): resuming a clear failed", e));
        }
    }

    public stop(): void {
        this.stopped = true;
    }

    // ------------------------------------------------------------------------------------------ desktop search index

    /**
     * psst desktop: drops the cleared messages from the Seshat message search index too (best effort, paging back
     * through the room once). The web has no such index.
     */
    public async purgeFromEventIndex(roomId: string, cutoff: number): Promise<void> {
        const manager = PlatformPeg.get()?.getEventIndexingManager();
        if (!manager) return;
        let from: string | null = null;
        try {
            do {
                if (this.stopped) return;
                const page = await retrying(() =>
                    this.client.createMessagesRequest(roomId, from, PAGE_SIZE, Direction.Backward),
                );
                for (const raw of page.chunk ?? []) {
                    const e = summarizeEvent(raw as unknown as Record<string, unknown>);
                    if (e && e.ts <= cutoff) await manager.deleteEvent(e.eventId).catch(() => false);
                }
                from = (page.chunk?.length ?? 0) > 0 && page.end && page.end !== from ? page.end : null;
            } while (from);
        } catch (e) {
            logger.warn("PSST (L2-18): removing cleared messages from the search index failed", e);
        }
    }
}

export let psstHistoryService: PsstHistoryService | null = null;

/** Starts the history markers for a client; returns the stop function. */
export function startPsstHistory(client: MatrixClient, onAdvanced: (roomId: string) => void): () => void {
    const store = PsstHistoryCutoffStore.instance;
    store.configure(client.getSafeUserId());
    const service = new PsstHistoryService(client);
    psstHistoryService = service;

    const onRoomAccountData = (event: MatrixEvent, room: Room): void => {
        if (event.getType() !== HISTORY_CLEARED_TYPE) return;
        const marker = parseMarker(event.getContent());
        if (marker) store.apply(room.roomId, marker);
    };
    const onAccountData = (event: MatrixEvent): void => {
        if (event.getType() !== HISTORY_CLEARED_INDEX_TYPE) return;
        for (const [roomId, marker] of Object.entries(parseIndex(event.getContent()))) store.apply(roomId, marker);
    };
    const onAdvance = (roomId: string, marker: HistoryClearedMarker): void => {
        onAdvanced(roomId);
        void service.purgeFromEventIndex(roomId, marker.clearedBeforeTs);
    };
    store.on(HISTORY_CUTOFF_ADVANCED, onAdvance);
    client.on(RoomEvent.AccountData, onRoomAccountData);
    client.on(ClientEvent.AccountData, onAccountData);

    let started = false;
    const onSync = (): void => {
        if (started || !client.isInitialSyncComplete()) return;
        started = true;
        client.off(ClientEvent.Sync, onSync);
        service.applySynced();
        service.resumePendingJobs();
    };
    client.on(ClientEvent.Sync, onSync);
    onSync();

    return () => {
        service.stop();
        client.off(ClientEvent.Sync, onSync);
        client.off(RoomEvent.AccountData, onRoomAccountData);
        client.off(ClientEvent.AccountData, onAccountData);
        store.off(HISTORY_CUTOFF_ADVANCED, onAdvance);
        store.configure(null);
        if (psstHistoryService === service) psstHistoryService = null;
    };
}
