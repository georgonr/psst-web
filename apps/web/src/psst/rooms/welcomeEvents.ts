/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, B1): the welcome message on top of the js-sdk — setting it, re-posting it after joins (devices of
 * members with PL ≥ 50), and finding the card for a new member.
 */

import {
    EventType,
    type IRoomTimelineData,
    type MatrixClient,
    MatrixEvent,
    type Room,
    RoomEvent,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { readJSON, writeJSON } from "../common/matrixRaw";
import {
    parseWelcomeEvent,
    parseWelcomeState,
    PSST_WELCOME_EVENT_TYPE,
    type PsstWelcomeCandidate,
    type PsstWelcomeState,
    repostDelayMs,
    shouldRepostWelcome,
    welcomeEventContent,
    welcomeForMember,
    welcomeStateContent,
} from "./welcome";

export function welcomeStateOfRoom(room: Room | null | undefined): PsstWelcomeState {
    return parseWelcomeState(room?.currentState.getStateEvents(PSST_WELCOME_EVENT_TYPE, "")?.getContent());
}

export function canSetWelcome(room: Room, client: MatrixClient): boolean {
    return room.currentState.mayClientSendStateEvent(PSST_WELCOME_EVENT_TYPE, client);
}

/** Decrypted welcome events in the loaded live timeline. */
export function welcomeEventsInTimeline(room: Room): (PsstWelcomeCandidate & { sender?: string })[] {
    const result: (PsstWelcomeCandidate & { sender?: string })[] = [];
    for (const ev of room.getLiveTimeline().getEvents()) {
        if (ev.getType() !== PSST_WELCOME_EVENT_TYPE || ev.isRedacted()) continue;
        const message = parseWelcomeEvent(ev.getContent());
        const id = ev.getId();
        if (message && id) result.push({ eventId: id, ts: ev.getTs(), body: message.body, sender: ev.getSender() });
    }
    return result;
}

/** The newest welcome event (also undecryptable ones still in transit count by their type after decryption). */
function latestWelcomeTs(room: Room): number | undefined {
    let latest: number | undefined;
    for (const ev of room.getLiveTimeline().getEvents()) {
        if (ev.getType() !== PSST_WELCOME_EVENT_TYPE) continue;
        if (latest === undefined || ev.getTs() > latest) latest = ev.getTs();
    }
    return latest;
}

const TEXT_CACHE_KEY = "psst_welcome_texts";

/** This device's copy of welcome texts it set or decrypted (event ID → text), for re-posts. */
function cachedText(eventId: string): string | undefined {
    return readJSON<Record<string, string>>(TEXT_CACHE_KEY)?.[eventId];
}

function cacheText(eventId: string, body: string): void {
    const cache = readJSON<Record<string, string>>(TEXT_CACHE_KEY) ?? {};
    cache[eventId] = body;
    const entries = Object.entries(cache).slice(-50);
    writeJSON(TEXT_CACHE_KEY, Object.fromEntries(entries));
}

/** The current welcome text: from the loaded timeline, the local cache, or the original event fetched and decrypted. */
export async function currentWelcomeText(client: MatrixClient, room: Room): Promise<string | undefined> {
    const state = welcomeStateOfRoom(room);
    if (!state.eventId) return undefined;
    const loaded = welcomeEventsInTimeline(room).sort((a, b) => b.ts - a.ts)[0];
    if (loaded) return loaded.body;
    const cached = cachedText(state.eventId);
    if (cached) return cached;
    try {
        const raw = await client.fetchRoomEvent(room.roomId, state.eventId);
        const ev = new MatrixEvent(raw);
        await client.decryptEventIfNeeded(ev);
        const body = parseWelcomeEvent(ev.getContent())?.body;
        if (body) cacheText(state.eventId, body);
        return body;
    } catch (e) {
        logger.warn("psst: loading the welcome message failed", e);
        return undefined;
    }
}

/** Sends the welcome (encrypted timeline event) and points the state at it. */
export async function setWelcome(client: MatrixClient, roomId: string, text: string): Promise<void> {
    const { event_id: eventId } = await client.sendEvent(
        roomId,
        PSST_WELCOME_EVENT_TYPE as never,
        welcomeEventContent(text) as never,
    );
    cacheText(eventId, text);
    await client.sendStateEvent(
        roomId,
        PSST_WELCOME_EVENT_TYPE as never,
        welcomeStateContent(true, eventId) as never,
        "",
    );
}

export async function disableWelcome(client: MatrixClient, roomId: string): Promise<void> {
    await client.sendStateEvent(roomId, PSST_WELCOME_EVENT_TYPE as never, welcomeStateContent(false) as never, "");
}

// ----- The card -----

const DISMISSED_KEY = "psst_welcome_dismissed";
/** Members who joined this long before a welcome event don't get the card (they are not new members). */
const CARD_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function isWelcomeDismissed(roomId: string): boolean {
    return !!readJSON<Record<string, string>>(DISMISSED_KEY)?.[roomId];
}

export function dismissWelcome(roomId: string, eventId: string): void {
    const dismissed = readJSON<Record<string, string>>(DISMISSED_KEY) ?? {};
    dismissed[roomId] = eventId;
    writeJSON(DISMISSED_KEY, dismissed);
}

/** The welcome card for the current user in this room, if any. */
export function welcomeCardFor(room: Room, client: MatrixClient): PsstWelcomeCandidate | null {
    if (room.getMyMembership() !== KnownMembership.Join || isWelcomeDismissed(room.roomId)) return null;
    if (!welcomeStateOfRoom(room).enabled) return null;
    const me = client.getSafeUserId();
    const myJoin = room.currentState.getMember(me)?.events.member;
    const joinTs = myJoin?.getContent().membership === KnownMembership.Join ? myJoin.getTs() : undefined;
    const candidates = welcomeEventsInTimeline(room).filter(
        (c) => c.sender !== me && (joinTs === undefined || c.ts - joinTs <= CARD_WINDOW_MS),
    );
    // PSST (R-2701): members who were already in the room when the welcome was set get no card.
    const originalId = welcomeStateOfRoom(room).eventId;
    const setTs =
        (originalId ? room.findEventById(originalId)?.getTs() : undefined) ??
        room.currentState.getStateEvents(PSST_WELCOME_EVENT_TYPE, "")?.getTs();
    return welcomeForMember(candidates, joinTs, setTs);
}

// ----- Re-posts -----

const REPOST_KEY = "psst_welcome_reposts";

function lastRepostAt(roomId: string): number | undefined {
    return readJSON<Record<string, number>>(REPOST_KEY)?.[roomId];
}

function recordRepost(roomId: string, at: number): void {
    const map = readJSON<Record<string, number>>(REPOST_KEY) ?? {};
    map[roomId] = at;
    writeJSON(REPOST_KEY, map);
}

function powerLevelOf(room: Room, userId: string): number {
    return room.getMember(userId)?.powerLevel ?? 0;
}

/**
 * Re-posts the welcome after joins of other users: on a join newer than the latest welcome, wait a random 5–60 s,
 * check again (another admin's device may have re-posted meanwhile), then send `{"body", "repost_of"}`.
 */
export function startPsstWelcome(client: MatrixClient): () => void {
    const timers = new Map<string, number>();

    const decide = (room: Room, join: MatrixEvent): boolean => {
        const state = welcomeStateOfRoom(room);
        return shouldRepostWelcome({
            enabled: state.enabled,
            myUserId: client.getSafeUserId(),
            myPowerLevel: powerLevelOf(room, client.getSafeUserId()),
            joinUserId: join.getStateKey() ?? "",
            joinTs: join.getTs(),
            latestWelcomeTs: latestWelcomeTs(room),
            lastRepostAt: lastRepostAt(room.roomId),
            now: Date.now(),
        });
    };

    const repost = async (room: Room, join: MatrixEvent): Promise<void> => {
        if (!decide(room, join)) return;
        const state = welcomeStateOfRoom(room);
        const body = await currentWelcomeText(client, room);
        if (!body || !state.eventId || !decide(room, join)) return;
        recordRepost(room.roomId, Date.now());
        await client.sendEvent(
            room.roomId,
            PSST_WELCOME_EVENT_TYPE as never,
            welcomeEventContent(body, state.eventId) as never,
        );
    };

    const onTimeline = (
        ev: MatrixEvent,
        room: Room | undefined,
        toStartOfTimeline: boolean | undefined,
        _removed: boolean,
        data: IRoomTimelineData,
    ): void => {
        if (!room || toStartOfTimeline || !data?.liveEvent) return;
        if (ev.getType() !== EventType.RoomMember || ev.getContent().membership !== KnownMembership.Join) return;
        if (ev.getPrevContent().membership === KnownMembership.Join) return; // profile change
        if (room.getMyMembership() !== KnownMembership.Join || timers.has(room.roomId)) return;
        if (!decide(room, ev)) return;
        const timer = window.setTimeout(() => {
            timers.delete(room.roomId);
            repost(room, ev).catch((e) => logger.warn("psst: re-posting the welcome failed", e));
        }, repostDelayMs(Math.random()));
        timers.set(room.roomId, timer);
    };

    client.on(RoomEvent.Timeline, onTimeline);
    return () => {
        client.removeListener(RoomEvent.Timeline, onTimeline);
        for (const timer of timers.values()) window.clearTimeout(timer);
        timers.clear();
    };
}
