/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-18): "clear history" — wire format byte-compatible with iOS `PsstHistory` (HistoryMarker.swift,
 * RedactionPlanning.swift).
 *
 * Room account data (per user and room, synced to all own devices, NOT end-to-end encrypted — so only a server
 * timestamp and an event ID, never content):
 *   type `eu.macet.psst.history_cleared`  {"version":1,"cleared_before_ts":<origin_server_ts ms>,"cleared_before_event":"$…"}
 * Everything up to and including that event (origin_server_ts <= cleared_before_ts) is hidden on every own device.
 * Global index (a hint for clients that can't read custom room account data, e.g. the iOS Rust SDK):
 *   type `eu.macet.psst.history_cleared_index`  {"version":1,"rooms":{"!room":{"version":1,"cleared_before_ts":…,"cleared_before_event":"$…"}}}
 */

export const HISTORY_CLEARED_TYPE = "eu.macet.psst.history_cleared";
export const HISTORY_CLEARED_INDEX_TYPE = "eu.macet.psst.history_cleared_index";
export const HISTORY_MARKER_VERSION = 1;
/** Account data content is limited to 64 KiB by the server: keep the newest entries only. */
export const HISTORY_INDEX_MAX_ROOMS = 400;
export const REDACTION_BATCH_SIZE = 20;

export interface HistoryClearedMarker {
    version: number;
    clearedBeforeTs: number;
    clearedBeforeEvent: string | null;
}

/** Lenient parse: missing version counts as 1, the timestamp may be an integer, a float or a string. */
export function parseMarker(content: unknown): HistoryClearedMarker | null {
    if (!content || typeof content !== "object" || Array.isArray(content)) return null;
    const c = content as Record<string, unknown>;
    const raw = c["cleared_before_ts"];
    let ts: number | null = null;
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) ts = Math.floor(raw);
    else if (typeof raw === "string" && /^\d+$/.test(raw)) ts = Number(raw);
    if (ts === null) return null;
    const version = typeof c["version"] === "number" ? c["version"] : 1;
    const event = c["cleared_before_event"];
    return {
        version,
        clearedBeforeTs: ts,
        clearedBeforeEvent: typeof event === "string" && event.startsWith("$") ? event : null,
    };
}

export function encodeMarker(marker: HistoryClearedMarker): Record<string, unknown> {
    const out: Record<string, unknown> = { version: marker.version, cleared_before_ts: marker.clearedBeforeTs };
    if (marker.clearedBeforeEvent) out["cleared_before_event"] = marker.clearedBeforeEvent;
    return out;
}

/** A cutoff only ever moves forward: the later of the two. */
export function mergeMarker(a: HistoryClearedMarker, b: HistoryClearedMarker | null | undefined): HistoryClearedMarker {
    if (!b) return a;
    return b.clearedBeforeTs > a.clearedBeforeTs ? b : a;
}

/** Whether an event (origin_server_ts ms, event ID if known) lies at or before the cutoff. */
export function markerHides(
    marker: HistoryClearedMarker | null | undefined,
    ts: number,
    eventId?: string | null,
): boolean {
    if (!marker) return false;
    if (eventId && eventId === marker.clearedBeforeEvent) return true;
    return ts <= marker.clearedBeforeTs;
}

export type HistoryIndex = Record<string, HistoryClearedMarker>;

export function parseIndex(content: unknown): HistoryIndex {
    const rooms = (content as { rooms?: unknown } | null | undefined)?.rooms;
    if (!rooms || typeof rooms !== "object" || Array.isArray(rooms)) return {};
    const out: HistoryIndex = {};
    for (const [roomId, value] of Object.entries(rooms as Record<string, unknown>)) {
        if (!roomId.startsWith("!")) continue;
        const marker = parseMarker(value);
        if (marker) out[roomId] = marker;
    }
    return out;
}

export function encodeIndex(index: HistoryIndex): Record<string, unknown> {
    const kept = Object.entries(index)
        .sort((a, b) => b[1].clearedBeforeTs - a[1].clearedBeforeTs)
        .slice(0, HISTORY_INDEX_MAX_ROOMS);
    const rooms: Record<string, unknown> = {};
    for (const [roomId, marker] of kept) rooms[roomId] = encodeMarker(marker);
    return { version: 1, rooms };
}

/** Adds / advances a room's cutoff; returns the new index or null when nothing changed. */
export function recordInIndex(index: HistoryIndex, roomId: string, marker: HistoryClearedMarker): HistoryIndex | null {
    const merged = mergeMarker(marker, index[roomId]);
    const old = index[roomId];
    if (
        old &&
        old.clearedBeforeTs === merged.clearedBeforeTs &&
        old.clearedBeforeEvent === merged.clearedBeforeEvent &&
        old.version === merged.version
    ) {
        return null;
    }
    return { ...index, [roomId]: merged };
}

// ---------------------------------------------------------------------------------------------- redactions

export interface RedactionPermissions {
    canRedactOwn: boolean;
    canRedactOthers: boolean;
    ownLevel: number;
    redactLevel: number;
}

function int(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
    if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
    return null;
}

/**
 * From an `m.room.power_levels` content (null = no power levels event: the creator has 100, others 0, redact 50).
 * Sending a redaction needs `events["m.room.redaction"]` (else `events_default`); redacting someone else's event
 * additionally needs `redact`. Room v12 creators are above every level.
 */
export function redactionPermissions(
    content: Record<string, unknown> | null | undefined,
    ownUserId: string,
    /** Room v12 (MSC4289) creators only — they are above every level and are not listed in `users`. */
    creatorIds: Set<string> = new Set(),
): RedactionPermissions {
    const isCreator = creatorIds.has(ownUserId);
    if (!content) {
        const own = isCreator ? 100 : 0;
        return { canRedactOwn: true, canRedactOthers: own >= 50, ownLevel: own, redactLevel: 50 };
    }
    const users = (content["users"] as Record<string, unknown> | undefined) ?? {};
    const events = (content["events"] as Record<string, unknown> | undefined) ?? {};
    const usersDefault = int(content["users_default"]) ?? 0;
    const eventsDefault = int(content["events_default"]) ?? 0;
    const redact = int(content["redact"]) ?? 50;
    const redactionEvent = int(events["m.room.redaction"]) ?? eventsDefault;
    const own = isCreator ? Number.MAX_SAFE_INTEGER : (int(users[ownUserId]) ?? usersDefault);
    return {
        canRedactOwn: own >= redactionEvent,
        canRedactOthers: own >= redactionEvent && own >= redact,
        ownLevel: own,
        redactLevel: redact,
    };
}

export type RedactionOthers =
    | { kind: "notOneToOne" }
    | { kind: "included" }
    | { kind: "notPermitted"; ownLevel: number; requiredLevel: number };

export interface RedactionScope {
    ownMessages: boolean;
    others: RedactionOthers;
}

export function resolveScope(permissions: RedactionPermissions, isOneToOne: boolean): RedactionScope {
    let others: RedactionOthers;
    if (!isOneToOne) others = { kind: "notOneToOne" };
    else if (permissions.canRedactOthers) others = { kind: "included" };
    else others = { kind: "notPermitted", ownLevel: permissions.ownLevel, requiredLevel: permissions.redactLevel };
    return { ownMessages: permissions.canRedactOwn, others };
}

export interface HistoryEventSummary {
    eventId: string;
    sender: string;
    type: string;
    isState: boolean;
    isRedacted: boolean;
    ts: number;
}

/** One event of a `/messages` chunk (envelope only — encrypted content is not needed). */
export function summarizeEvent(event: Record<string, unknown>): HistoryEventSummary | null {
    const eventId = event["event_id"];
    const sender = event["sender"];
    const type = event["type"];
    if (typeof eventId !== "string" || typeof sender !== "string" || typeof type !== "string") return null;
    const unsigned = (event["unsigned"] as Record<string, unknown> | undefined) ?? {};
    const content = (event["content"] as Record<string, unknown> | undefined) ?? {};
    const ts = typeof event["origin_server_ts"] === "number" ? event["origin_server_ts"] : 0;
    return {
        eventId,
        sender,
        type,
        isState: event["state_key"] !== undefined,
        isRedacted: unsigned["redacted_because"] !== undefined || Object.keys(content).length === 0,
        ts,
    };
}

export function shouldRedact(
    e: HistoryEventSummary,
    ownUserId: string,
    scope: RedactionScope,
    cutoff: number,
): boolean {
    if (e.isState || e.isRedacted || e.type === "m.room.redaction" || e.ts > cutoff) return false;
    if (e.sender === ownUserId) return scope.ownMessages;
    return scope.others.kind === "included";
}

/** The event IDs to redact, in the given order (newest first from a backwards pagination), without duplicates. */
export function planRedactions(
    events: HistoryEventSummary[],
    ownUserId: string,
    scope: RedactionScope,
    cutoff: number,
): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const e of events) {
        if (shouldRedact(e, ownUserId, scope, cutoff) && !seen.has(e.eventId)) {
            seen.add(e.eventId);
            out.push(e.eventId);
        }
    }
    return out;
}

export function batches<T>(items: T[], size = REDACTION_BATCH_SIZE): T[][] {
    if (size <= 0) return [items];
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}
