/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612): plain client-server calls for psst's own account data types (`eu.macet.psst.*`), so they need no
 * entries in the js-sdk's typed account data maps. Account data is NOT end-to-end encrypted: callers only ever store
 * IDs, timestamps and flags there.
 */

import { type MatrixClient, Method, MatrixError } from "matrix-js-sdk/src/matrix";
import { encodeUri } from "matrix-js-sdk/src/utils";

export type RawFetch = { kind: "content"; content: Record<string, unknown> } | { kind: "notSet" } | { kind: "failed" };

function isNotFound(e: unknown): boolean {
    return e instanceof MatrixError ? e.errcode === "M_NOT_FOUND" || e.httpStatus === 404 : false;
}

/** GET the user's global account data from the server (not the synced copy). */
export async function fetchAccountData(client: MatrixClient, type: string): Promise<RawFetch> {
    const path = encodeUri("/user/$userId/account_data/$type", { $userId: client.getSafeUserId(), $type: type });
    try {
        const content = await client.http.authedRequest<Record<string, unknown>>(Method.Get, path);
        return { kind: "content", content: content ?? {} };
    } catch (e) {
        return isNotFound(e) ? { kind: "notSet" } : { kind: "failed" };
    }
}

export async function putAccountData(client: MatrixClient, type: string, content: object): Promise<void> {
    const path = encodeUri("/user/$userId/account_data/$type", { $userId: client.getSafeUserId(), $type: type });
    await client.http.authedRequest(Method.Put, path, undefined, content as Record<string, unknown>);
}

/** The synced copy of global account data (no request). */
export function syncedAccountData(client: MatrixClient, type: string): Record<string, unknown> | undefined {
    const event = (client.getAccountData as (t: string) => { getContent(): Record<string, unknown> } | undefined)(type);
    return event?.getContent();
}

export async function fetchRoomAccountData(client: MatrixClient, roomId: string, type: string): Promise<RawFetch> {
    const path = encodeUri("/user/$userId/rooms/$roomId/account_data/$type", {
        $userId: client.getSafeUserId(),
        $roomId: roomId,
        $type: type,
    });
    try {
        const content = await client.http.authedRequest<Record<string, unknown>>(Method.Get, path);
        return { kind: "content", content: content ?? {} };
    } catch (e) {
        return isNotFound(e) ? { kind: "notSet" } : { kind: "failed" };
    }
}

export async function putRoomAccountData(
    client: MatrixClient,
    roomId: string,
    type: string,
    content: object,
): Promise<void> {
    const path = encodeUri("/user/$userId/rooms/$roomId/account_data/$type", {
        $userId: client.getSafeUserId(),
        $roomId: roomId,
        $type: type,
    });
    await client.http.authedRequest(Method.Put, path, undefined, content as Record<string, unknown>);
}

/** Waits `ms` milliseconds. */
export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** `retry_after_ms` of a 429 answer (default 1 s), or null when the error is not a rate limit. */
export function retryAfterMs(e: unknown): number | null {
    if (!(e instanceof MatrixError)) return null;
    if (e.errcode !== "M_LIMIT_EXCEEDED" && e.httpStatus !== 429) return null;
    const value = (e.data as { retry_after_ms?: unknown } | undefined)?.retry_after_ms;
    return typeof value === "number" && value > 0 ? Math.min(value, 60_000) : 1000;
}

/** Simple localStorage JSON helpers (every access in try/catch: storage may be unavailable). */
export function readJSON<T>(key: string): T | null {
    try {
        const raw = window.localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : null;
    } catch {
        return null;
    }
}

export function writeJSON(key: string, value: unknown): boolean {
    try {
        if (value === null || value === undefined) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch {
        return false;
    }
}
