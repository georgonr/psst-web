/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, B1): the welcome message of a group, channel or community (shared spec R-2701 v1).
 *
 *   timeline event `eu.macet.psst.welcome` (encrypted like any message)  {"body":"…","version":1}
 *                                              a re-post                 {"body":"…","repost_of":"$orig","version":1}
 *   state `eu.macet.psst.welcome`, key ""      {"enabled":true,"event_id":"$orig","version":1} / {"enabled":false,"version":1}
 *
 * The text is only ever in the encrypted event; the state carries a flag and an ID. Megolm keys from before a join are
 * not shared with the new member, so the devices of admins / moderators (PL ≥ 50) re-post the welcome after joins.
 */

import { graphemes, isJsonObject, jsonBool, jsonInt, type JsonObject } from "../psstText";

export const PSST_WELCOME_EVENT_TYPE = "eu.macet.psst.welcome";
export const PSST_WELCOME_VERSION = 1;
export const PSST_WELCOME_MAX_CHARS = 1000;
/** Power level of the members whose devices re-post the welcome. */
export const PSST_WELCOME_REPOSTER_LEVEL = 50;
/** At most one re-post per room per device in this time. */
export const PSST_WELCOME_REPOST_INTERVAL_MS = 10 * 60 * 1000;
export const PSST_WELCOME_DELAY_MIN_MS = 5_000;
export const PSST_WELCOME_DELAY_MAX_MS = 60_000;

export interface PsstWelcomeMessage {
    body: string;
    repostOf?: string;
    version: number;
}

export interface PsstWelcomeState {
    enabled: boolean;
    eventId?: string;
    version: number;
}

export function welcomeEventContent(body: string, repostOf?: string): JsonObject {
    const content: JsonObject = { body, version: PSST_WELCOME_VERSION };
    if (repostOf) content["repost_of"] = repostOf;
    return content;
}

export function parseWelcomeEvent(content: unknown): PsstWelcomeMessage | null {
    if (!isJsonObject(content)) return null;
    const body = content["body"];
    const version = jsonInt(content["version"]);
    if (typeof body !== "string" || body.trim().length === 0 || version === undefined || version < 1) return null;
    const repostOf = content["repost_of"];
    return { body, version, repostOf: typeof repostOf === "string" && repostOf.startsWith("$") ? repostOf : undefined };
}

export function welcomeStateContent(enabled: boolean, eventId?: string): JsonObject {
    if (!enabled || !eventId) return { enabled: false, version: PSST_WELCOME_VERSION };
    return { enabled: true, event_id: eventId, version: PSST_WELCOME_VERSION };
}

/** Reads the state; `enabled` only with an event ID. Missing / empty state is "off". */
export function parseWelcomeState(content: unknown): PsstWelcomeState {
    if (!isJsonObject(content)) return { enabled: false, version: PSST_WELCOME_VERSION };
    const rawEventId = content["event_id"];
    const eventId = typeof rawEventId === "string" ? rawEventId : undefined;
    const enabled = (jsonBool(content["enabled"]) ?? false) && !!eventId?.startsWith("$");
    return {
        enabled,
        eventId: enabled ? eventId : undefined,
        version: jsonInt(content["version"]) ?? PSST_WELCOME_VERSION,
    };
}

export type PsstWelcomeTextError = "empty" | "too_long";

/** The text to send (trimmed) or why it can't be sent. */
export function validateWelcomeText(
    text: string,
): { ok: true; text: string } | { ok: false; error: PsstWelcomeTextError } {
    const trimmed = text.trim();
    if (trimmed.length === 0) return { ok: false, error: "empty" };
    if (graphemes(trimmed).length > PSST_WELCOME_MAX_CHARS) return { ok: false, error: "too_long" };
    return { ok: true, text: trimmed };
}

export interface PsstWelcomeRepostInput {
    enabled: boolean;
    myUserId: string;
    myPowerLevel: number;
    joinUserId: string;
    joinTs: number;
    /** `origin_server_ts` of the newest welcome event (original or re-post) known in the room. */
    latestWelcomeTs: number | undefined;
    /** When this device last re-posted in this room. */
    lastRepostAt: number | undefined;
    now: number;
}

/** Whether this device should (still) re-post the welcome for a join. Checked on the join and again after the delay. */
export function shouldRepostWelcome(input: PsstWelcomeRepostInput): boolean {
    if (!input.enabled) return false;
    if (input.joinUserId === input.myUserId) return false;
    if (input.myPowerLevel < PSST_WELCOME_REPOSTER_LEVEL) return false;
    if (input.latestWelcomeTs !== undefined && input.joinTs <= input.latestWelcomeTs) return false;
    if (input.lastRepostAt !== undefined && input.now - input.lastRepostAt < PSST_WELCOME_REPOST_INTERVAL_MS) {
        return false;
    }
    return true;
}

/** A random wait of 5–60 s from `random` in [0, 1). */
export function repostDelayMs(random: number): number {
    const r = Math.min(Math.max(random, 0), 1);
    return Math.round(PSST_WELCOME_DELAY_MIN_MS + r * (PSST_WELCOME_DELAY_MAX_MS - PSST_WELCOME_DELAY_MIN_MS));
}

export interface PsstWelcomeCandidate {
    eventId: string;
    ts: number;
    body: string;
}

/**
 * The welcome card for a member: the newest decrypted welcome event sent at or after their own join.
 *
 * PSST (R-2701): only for new members — whoever was already a member when the welcome was set (`welcomeSetTs`, the
 * `origin_server_ts` of the original welcome or of its state) is not new, so neither the original nor the re-posts
 * for later joins give them a card.
 */
export function welcomeForMember(
    candidates: PsstWelcomeCandidate[],
    myJoinTs: number | undefined,
    welcomeSetTs?: number,
): PsstWelcomeCandidate | null {
    if (myJoinTs === undefined) return null;
    if (welcomeSetTs !== undefined && myJoinTs <= welcomeSetTs) return null;
    let best: PsstWelcomeCandidate | null = null;
    for (const c of candidates) {
        if (c.ts < myJoinTs) continue;
        if (!best || c.ts > best.ts) best = c;
    }
    return best;
}
