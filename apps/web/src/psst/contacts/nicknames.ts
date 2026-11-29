/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-19): custom contact names — wire format, per-entry merge and validation, byte-compatible with
 * iOS `PsstContacts` (PsstNicknameCodec.swift, PsstNicknames.swift).
 *
 * 1. Global account data `eu.macet.psst.private_store` (NOT end-to-end encrypted) holds only where the names are:
 *    {"version":1,"room_id":"!…","created_ts":<ms>}.
 * 2. The names live in a private room (only the user, encrypted from creation). Each change sends the whole map as
 *    one Megolm-encrypted `m.room.message`:
 *      {"msgtype":"m.notice","body":"psst: súkromné nastavenia (kontaktné mená) …",
 *       "eu.macet.psst.nicknames":{"version":1,"names":{"@u:psst.pro":{"name":"Janko","ts":<ms>},
 *                                                       "@v:psst.pro":{"ts":<ms>}},          ← restored (tombstone)
 *                                  "updated_ts":<ms>}}
 *    A plain string value ("@u:psst.pro":"Janko") is accepted too and gets `updated_ts` as its time.
 * The room is recognised by the ID in the account data (never by its name), so psst lab and psst share it.
 */

export const PSST_PRIVATE_STORE_TYPE = "eu.macet.psst.private_store";
export const PSST_NICKNAMES_FIELD = "eu.macet.psst.nicknames";
export const PSST_NICKNAMES_VERSION = 1;
export const PSST_NICKNAME_MAX_LENGTH = 64;

export interface NicknameEntry {
    /** The custom name; null = the user restored the original name. */
    name: string | null;
    /** When this entry was edited (ms since 1970). */
    ts: number;
}

export type NicknameMap = Record<string, NicknameEntry>;

export interface PrivateStoreRecord {
    roomId: string;
    createdTs: number;
}

export function isUserId(value: string): boolean {
    return value.startsWith("@") && value.includes(":") && value.length <= 255;
}

// ---------------------------------------------------------------------------------------------- validation

/** Trimmed, whitespace runs collapsed, control characters removed, at most 64 characters; null when empty. */
export function normalizeNickname(input: string): string | null {
    const collapsed = input
        .replace(/[\p{Cc}\p{Cf}]/gu, "")
        .split(/\s+/u)
        .filter((part) => part.length > 0)
        .join(" ");
    if (!collapsed) return null;
    return graphemes(collapsed).slice(0, PSST_NICKNAME_MAX_LENGTH).join("");
}

/** User-perceived characters (Swift `Character`s), so the 64 limit counts like on iOS. */
function graphemes(text: string): string[] {
    const Segmenter = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
    if (Segmenter)
        return Array.from(new Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment);
    return Array.from(text);
}

export function isNicknameTooLong(input: string): boolean {
    return graphemes(input.trim()).length > PSST_NICKNAME_MAX_LENGTH;
}

// ---------------------------------------------------------------------------------------------- map + merge

function compareStrings(a: string, b: string): number {
    // Swift String comparison is by Unicode scalars; for the tie-break only determinism across devices matters.
    return a < b ? -1 : a > b ? 1 : 0;
}

/** The entry that wins when two devices edited the same contact. */
export function winner(lhs: NicknameEntry, rhs: NicknameEntry): NicknameEntry {
    if (lhs.ts !== rhs.ts) return lhs.ts > rhs.ts ? lhs : rhs;
    if (lhs.name === null && rhs.name === null) return lhs;
    if (lhs.name !== null && rhs.name === null) return lhs;
    if (lhs.name === null && rhs.name !== null) return rhs;
    return compareStrings(lhs.name!, rhs.name!) >= 0 ? lhs : rhs;
}

export function mergeMaps(a: NicknameMap, b: NicknameMap): NicknameMap {
    const result: NicknameMap = { ...a };
    for (const [userId, entry] of Object.entries(b)) {
        if (!isUserId(userId)) continue;
        result[userId] = result[userId] ? winner(result[userId], entry) : entry;
    }
    return result;
}

export function mapsEqual(a: NicknameMap, b: NicknameMap): boolean {
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every((k) => b[k] !== undefined && b[k].name === a[k].name && b[k].ts === a[k].ts);
}

/** True when publishing `mine` would teach `other` something new. */
export function hasNews(mine: NicknameMap, other: NicknameMap): boolean {
    return !mapsEqual(mergeMaps(other, mine), other);
}

/** The custom names in effect (tombstones left out). */
export function effectiveNames(map: NicknameMap): Record<string, string> {
    const names: Record<string, string> = {};
    for (const [userId, entry] of Object.entries(map)) if (entry.name !== null) names[userId] = entry.name;
    return names;
}

export function updatedTimestamp(map: NicknameMap): number {
    return Object.values(map).reduce((max, e) => Math.max(max, e.ts), 0);
}

/**
 * Sets (or, with null / blank, restores) a name. The timestamp is bumped past the current entry so a local edit
 * always wins over what this device already knows, even with a skewed clock.
 */
export function setNickname(map: NicknameMap, userId: string, name: string | null, now: number): NicknameMap {
    if (!isUserId(userId)) return map;
    const cleaned = name === null ? null : normalizeNickname(name);
    const ts = Math.max(now, (map[userId]?.ts ?? 0) + 1);
    return { ...map, [userId]: { name: cleaned, ts } };
}

// ---------------------------------------------------------------------------------------------- codec

function asNumber(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function nicknamePayload(map: NicknameMap): Record<string, unknown> {
    const names: Record<string, unknown> = {};
    for (const [userId, entry] of Object.entries(map)) {
        names[userId] = entry.name !== null ? { name: entry.name, ts: entry.ts } : { ts: entry.ts };
    }
    return { version: PSST_NICKNAMES_VERSION, names, updated_ts: updatedTimestamp(map) };
}

/** The `m.room.message` content to send (encrypted by the room). `body` is neutral and never contains a name. */
export function nicknameMessageContent(map: NicknameMap, noticeBody: string): Record<string, unknown> {
    return { msgtype: "m.notice", body: noticeBody, [PSST_NICKNAMES_FIELD]: nicknamePayload(map) };
}

/**
 * The map in an event content, or in a whole event (`{"type":…,"sender":…,"content":{…}}`). When `ownUserId` is
 * given and the event names a sender, it must be that user. Null when there is no valid map.
 */
export function decodeNicknames(input: unknown, ownUserId?: string): NicknameMap | null {
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    let object = input as Record<string, unknown>;
    const content = object["content"];
    if (content && typeof content === "object" && !Array.isArray(content)) {
        if (ownUserId !== undefined && typeof object["sender"] === "string" && object["sender"] !== ownUserId) {
            return null;
        }
        if (typeof object["type"] === "string" && object["type"] !== "m.room.message") return null;
        object = content as Record<string, unknown>;
    }
    const payload = object[PSST_NICKNAMES_FIELD];
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const names = (payload as Record<string, unknown>)["names"];
    if (!names || typeof names !== "object" || Array.isArray(names)) return null;
    const updated = asNumber((payload as Record<string, unknown>)["updated_ts"]) ?? 0;
    const map: NicknameMap = {};
    for (const [userId, value] of Object.entries(names as Record<string, unknown>)) {
        if (!isUserId(userId)) continue;
        if (typeof value === "string") {
            map[userId] = { name: normalizeNickname(value), ts: updated };
        } else if (value && typeof value === "object" && !Array.isArray(value)) {
            const v = value as Record<string, unknown>;
            const name = typeof v["name"] === "string" ? normalizeNickname(v["name"]) : null;
            map[userId] = { name, ts: asNumber(v["ts"]) ?? updated };
        }
    }
    return map;
}

export function decodePrivateStoreRecord(content: unknown): PrivateStoreRecord | null {
    if (!content || typeof content !== "object") return null;
    const c = content as Record<string, unknown>;
    const roomId = c["room_id"];
    if (typeof roomId !== "string" || !roomId.startsWith("!")) return null;
    return { roomId, createdTs: asNumber(c["created_ts"]) ?? 0 };
}

export function encodePrivateStoreRecord(record: PrivateStoreRecord): Record<string, unknown> {
    return { version: 1, room_id: record.roomId, created_ts: record.createdTs };
}

/** Two devices created a room at the same time: everyone keeps the oldest (then the smaller room ID). */
export function recordWinner(lhs: PrivateStoreRecord, rhs: PrivateStoreRecord): PrivateStoreRecord {
    if (lhs.createdTs !== rhs.createdTs) return lhs.createdTs < rhs.createdTs ? lhs : rhs;
    return compareStrings(lhs.roomId, rhs.roomId) <= 0 ? lhs : rhs;
}

// ---------------------------------------------------------------------------------------------- resolution

/** The person's name: custom name > their own display name > Matrix ID. */
export function personName(userId: string, displayName: string | undefined | null, map: NicknameMap): string {
    const nickname = map[userId]?.name;
    if (nickname) return nickname;
    if (displayName) return displayName;
    return userId;
}
