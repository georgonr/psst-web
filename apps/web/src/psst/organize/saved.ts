/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-10): saved messages — identical to psst iOS (`Components/PsstOrganize`, PsstSavedMessages.swift).
 *
 * Account data `eu.macet.psst.saved_messages` = {"version":1,"room_id":"!…","created_ts":<ms>} (room ID only). The room
 * is a normal private room with the user as its only member, end-to-end encrypted from creation.
 * Race: two devices may both create a room before either sees the other's account data. Every device applies the same
 * rule — the OLDEST `created_ts` wins, ties by the smaller room ID — and rewrites the account data when its own record
 * is the winner. The losing room is not left or deleted automatically.
 */

import { type ICreateRoomOpts, Preset, Visibility } from "matrix-js-sdk/src/matrix";

import { escapeHtml, isJsonObject, jsonInt, type JsonObject } from "../psstText";

export const PSST_SAVED_MESSAGES_EVENT_TYPE = "eu.macet.psst.saved_messages";
export const PSST_SAVED_FROM_KEY = "eu.macet.psst.saved_from";
export const PSST_SAVED_VERSION = 1;

export interface PsstSavedRecord {
    roomId: string;
    /** Creation time (ms since 1970) as written by the creating device. */
    createdTs: number;
    version: number;
}

export function decodeSavedRecord(content: unknown): PsstSavedRecord | null {
    if (!isJsonObject(content)) return null;
    const roomId = content["room_id"];
    if (typeof roomId !== "string" || !roomId.startsWith("!")) return null;
    const created = jsonInt(content["created_ts"]);
    return {
        roomId,
        createdTs: created !== undefined && created > 0 ? created : 0,
        version: jsonInt(content["version"]) ?? 1,
    };
}

export function encodeSavedRecord(record: PsstSavedRecord): JsonObject {
    return {
        version: Math.max(record.version, PSST_SAVED_VERSION),
        room_id: record.roomId,
        created_ts: record.createdTs,
    };
}

/** Oldest creation wins, then the smaller room ID. A record without a timestamp (0) counts as the oldest. */
export function savedRecordWinner(a: PsstSavedRecord, b: PsstSavedRecord): PsstSavedRecord {
    if (a.createdTs !== b.createdTs) return a.createdTs < b.createdTs ? a : b;
    return a.roomId <= b.roomId ? a : b;
}

export type PsstSavedResolution =
    | { kind: "use"; record: PsstSavedRecord }
    | { kind: "use_and_write"; record: PsstSavedRecord }
    | { kind: "create" };

function sameRecord(a: PsstSavedRecord, b: PsstSavedRecord): boolean {
    return a.roomId === b.roomId && a.createdTs === b.createdTs && a.version === b.version;
}

/** What to do after reading the server's record, given the room this device created (if any). */
export function resolveSavedRoom(
    server: PsstSavedRecord | null,
    createdHere: PsstSavedRecord | null,
): PsstSavedResolution {
    if (!server && !createdHere) return { kind: "create" };
    if (server && !createdHere) return { kind: "use", record: server };
    if (!server && createdHere) return { kind: "use_and_write", record: createdHere };
    if (server!.roomId === createdHere!.roomId) return { kind: "use", record: server! };
    const winner = savedRecordWinner(server!, createdHere!);
    return sameRecord(winner, server!) ? { kind: "use", record: server! } : { kind: "use_and_write", record: winner };
}

/** The saved room: private, only the user, encrypted from creation (m.room.encryption in the initial state). */
export function savedRoomCreateOptions(texts: { name: string; topic: string }): ICreateRoomOpts {
    return {
        name: texts.name,
        topic: texts.topic,
        preset: Preset.PrivateChat,
        visibility: Visibility.Private,
        is_direct: false,
        initial_state: [{ type: "m.room.encryption", state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } }],
    };
}

// ----- Copied contents -----

/** Where a saved message came from. Goes into the (end-to-end encrypted) saved message itself. */
export interface PsstSavedSource {
    roomId: string;
    roomName: string;
    eventId?: string;
    senderId: string;
    senderName: string;
    ts: number;
}

export function savedSourceMetadata(source: PsstSavedSource): JsonObject {
    const meta: JsonObject = {
        room_id: source.roomId,
        sender: source.senderId,
        origin_server_ts: Math.max(0, Math.floor(source.ts)),
    };
    if (source.eventId) meta["event_id"] = source.eventId;
    return meta;
}

/** "Sender · Room · <date>" — `formatDate` gives the localized medium date + short time. */
export function savedAttribution(source: PsstSavedSource, formatDate: (ts: number) => string): string {
    const sender = source.senderName || source.senderId;
    return `${sender} · ${source.roomName} · ${formatDate(source.ts)}`;
}

/** A text message saved as a quote: `m.text` with a plain-text body and an HTML blockquote + attribution line. */
export function savedQuoteContent(text: string, source: PsstSavedSource, attribution: string): JsonObject {
    const lines = text.split("\n");
    const quotedBody = lines.map((line) => (line.length === 0 ? ">" : `> ${line}`)).join("\n");
    const html =
        "<blockquote>" +
        lines.map(escapeHtml).join("<br>") +
        "</blockquote>" +
        "<p>— " +
        escapeHtml(attribution) +
        "</p>";
    return {
        msgtype: "m.text",
        body: `${quotedBody}\n\n— ${attribution}`,
        format: "org.matrix.custom.html",
        formatted_body: html,
        [PSST_SAVED_FROM_KEY]: savedSourceMetadata(source),
    };
}

/** The notice sent right after a re-sent media message, saying where it came from. */
export function savedMediaAttributionContent(source: PsstSavedSource, attribution: string): JsonObject {
    return {
        msgtype: "m.notice",
        body: `↑ ${attribution}`,
        [PSST_SAVED_FROM_KEY]: savedSourceMetadata(source),
    };
}

const TEXT_MSGTYPES = new Set(["m.text", "m.notice", "m.emote"]);

export function isTextMsgtype(msgtype: unknown): boolean {
    return typeof msgtype === "string" && TEXT_MSGTYPES.has(msgtype);
}

/**
 * The content to re-send for a media message (same encrypted upload, like forwarding): the original content without
 * relations, edits and psst saved metadata.
 */
export function resendableContent(content: JsonObject): JsonObject {
    const copy: JsonObject = { ...content };
    delete copy["m.relates_to"];
    delete copy["m.new_content"];
    return copy;
}
