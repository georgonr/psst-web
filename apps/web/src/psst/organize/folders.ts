/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-11): chat folders — model, rules and the account data codec, identical to psst iOS
 * (`Components/PsstOrganize`, PsstFolder.swift).
 *
 * Account data `eu.macet.psst.folders` (global, synced to all the user's devices; NOT end-to-end encrypted, so it only
 * ever holds folder names, rule flags and room IDs — never message content):
 *   {"version":1,"folders":[{"id":"6F0…","name":"Work","emoji":"💼",
 *     "include":{"room_ids":["!a:psst.pro"],"direct":false,"groups":true,"channels":false},
 *     "exclude":{"room_ids":["!b:psst.pro"],"read":false,"muted":true}}]}
 * The array order is the tab order. Unknown keys are ignored; a document with a newer `version` is shown but never
 * overwritten (read-only).
 */

import { isJsonObject, jsonBool, jsonInt, type JsonObject } from "../psstText";

export const PSST_FOLDERS_EVENT_TYPE = "eu.macet.psst.folders";
export const PSST_FOLDERS_VERSION = 1;
export const PSST_FOLDERS_MAX = 20;

export interface PsstFolder {
    id: string;
    name: string;
    emoji?: string;
    /** Explicitly included chats (shown whatever the type rules say, unless also excluded). */
    includedRoomIds: string[];
    includeDirect: boolean;
    includeGroups: boolean;
    includeChannels: boolean;
    /** Explicitly excluded chats (always win). */
    excludedRoomIds: string[];
    /** "Exclude read" — only chats with unread messages are shown. */
    excludeRead: boolean;
    excludeMuted: boolean;
}

export interface PsstFolderSet {
    version: number;
    folders: PsstFolder[];
}

export function newFolderId(): string {
    if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID().toUpperCase();
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`.toUpperCase();
}

export function emptyFolder(id: string = newFolderId()): PsstFolder {
    return {
        id,
        name: "",
        includedRoomIds: [],
        includeDirect: false,
        includeGroups: false,
        includeChannels: false,
        excludedRoomIds: [],
        excludeRead: false,
        excludeMuted: false,
    };
}

/** A folder must include something, otherwise it would always be empty. */
export function folderHasInclusionRule(folder: PsstFolder): boolean {
    return folder.includeDirect || folder.includeGroups || folder.includeChannels || folder.includedRoomIds.length > 0;
}

export function isFolderValid(folder: PsstFolder): boolean {
    return folder.name.trim().length > 0 && folderHasInclusionRule(folder);
}

export function folderTitle(folder: PsstFolder): string {
    return folder.emoji ? `${folder.emoji} ${folder.name}` : folder.name;
}

export function isFolderSetReadOnly(set: PsstFolderSet): boolean {
    return set.version > PSST_FOLDERS_VERSION;
}

// ----- Chats and matching -----

export type PsstChatKind = "direct" | "group" | "channel" | "saved";

/** What the rules need to know about a chat. */
export interface PsstChatInfo {
    id: string;
    kind: PsstChatKind;
    isUnread: boolean;
    isMuted: boolean;
    isJoined: boolean;
}

/**
 * Whether the chat belongs into the folder:
 * 1. explicitly excluded → no; not joined (invites) → no;
 * 2. explicitly included or matching a type rule (DMs, groups, channels) → candidate (Saved only when included);
 * 3. "exclude read" and "exclude muted" then apply to every candidate, also the explicitly included ones.
 */
export function folderContains(folder: PsstFolder, chat: PsstChatInfo): boolean {
    if (!chat.isJoined || folder.excludedRoomIds.includes(chat.id)) return false;
    let typeMatch: boolean;
    switch (chat.kind) {
        case "direct":
            typeMatch = folder.includeDirect;
            break;
        case "group":
            typeMatch = folder.includeGroups;
            break;
        case "channel":
            typeMatch = folder.includeChannels;
            break;
        case "saved":
            typeMatch = false;
            break;
    }
    if (!typeMatch && !folder.includedRoomIds.includes(chat.id)) return false;
    if (folder.excludeRead && !chat.isUnread) return false;
    if (folder.excludeMuted && chat.isMuted) return false;
    return true;
}

// ----- Codec -----

function roomIds(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const id of value) {
        if (typeof id === "string" && id.startsWith("!") && !seen.has(id)) {
            seen.add(id);
            result.push(id);
        }
    }
    return result;
}

const flag = (value: unknown): boolean => jsonBool(value) ?? false;

/** Decodes the account data content; null when it is not a folder document (no `folders` array). */
export function decodeFolderSet(content: unknown): PsstFolderSet | null {
    if (!isJsonObject(content)) return null;
    const version = jsonInt(content["version"]) ?? 1;
    const rawFolders = content["folders"];
    if (!Array.isArray(rawFolders)) return null;
    const seen = new Set<string>();
    const folders: PsstFolder[] = [];
    for (const raw of rawFolders) {
        if (!isJsonObject(raw)) continue;
        const id = raw["id"];
        const name = raw["name"];
        if (typeof id !== "string" || !id || seen.has(id) || typeof name !== "string") continue;
        seen.add(id);
        const include = isJsonObject(raw["include"]) ? raw["include"] : {};
        const exclude = isJsonObject(raw["exclude"]) ? raw["exclude"] : {};
        const emoji = raw["emoji"];
        folders.push({
            id,
            name,
            emoji: typeof emoji === "string" && emoji.length > 0 ? emoji : undefined,
            includedRoomIds: roomIds(include["room_ids"]),
            includeDirect: flag(include["direct"]),
            includeGroups: flag(include["groups"]),
            includeChannels: flag(include["channels"]),
            excludedRoomIds: roomIds(exclude["room_ids"]),
            excludeRead: flag(exclude["read"]),
            excludeMuted: flag(exclude["muted"]),
        });
    }
    return { version, folders };
}

/** The account data content to write. */
export function encodeFolderSet(set: PsstFolderSet): JsonObject {
    return {
        version: Math.max(set.version, PSST_FOLDERS_VERSION),
        folders: set.folders.map((folder) => {
            const entry: JsonObject = {
                id: folder.id,
                name: folder.name,
                include: {
                    room_ids: folder.includedRoomIds,
                    direct: folder.includeDirect,
                    groups: folder.includeGroups,
                    channels: folder.includeChannels,
                },
                exclude: {
                    room_ids: folder.excludedRoomIds,
                    read: folder.excludeRead,
                    muted: folder.excludeMuted,
                },
            };
            if (folder.emoji) entry["emoji"] = folder.emoji;
            return entry;
        }),
    };
}

// ----- Editing -----

export function upsertFolder(set: PsstFolderSet, folder: PsstFolder): PsstFolderSet {
    const index = set.folders.findIndex((f) => f.id === folder.id);
    if (index >= 0) {
        const folders = [...set.folders];
        folders[index] = folder;
        return { ...set, folders };
    }
    if (set.folders.length >= PSST_FOLDERS_MAX) return set;
    return { ...set, folders: [...set.folders, folder] };
}

export function deleteFolder(set: PsstFolderSet, id: string): PsstFolderSet {
    return { ...set, folders: set.folders.filter((f) => f.id !== id) };
}

/** Moves the folder at `from` by `delta` positions (-1 = up, +1 = down). */
export function moveFolder(set: PsstFolderSet, from: number, delta: number): PsstFolderSet {
    const to = from + delta;
    if (from < 0 || from >= set.folders.length || to < 0 || to >= set.folders.length) return set;
    const folders = [...set.folders];
    const [moving] = folders.splice(from, 1);
    folders.splice(to, 0, moving);
    return { ...set, folders };
}

/** Removes room IDs of rooms the user left — keeps the account data small. */
export function pruneFolders(set: PsstFolderSet, leftRoomIds: Set<string>): PsstFolderSet {
    if (leftRoomIds.size === 0) return set;
    return {
        ...set,
        folders: set.folders.map((f) => ({
            ...f,
            includedRoomIds: f.includedRoomIds.filter((id) => !leftRoomIds.has(id)),
            excludedRoomIds: f.excludedRoomIds.filter((id) => !leftRoomIds.has(id)),
        })),
    };
}

/** A chat is either included or excluded explicitly, never both. */
export function toggleIncluded(folder: PsstFolder, roomId: string): PsstFolder {
    if (folder.includedRoomIds.includes(roomId)) {
        return { ...folder, includedRoomIds: folder.includedRoomIds.filter((id) => id !== roomId) };
    }
    return {
        ...folder,
        includedRoomIds: [...folder.includedRoomIds, roomId],
        excludedRoomIds: folder.excludedRoomIds.filter((id) => id !== roomId),
    };
}

export function toggleExcluded(folder: PsstFolder, roomId: string): PsstFolder {
    if (folder.excludedRoomIds.includes(roomId)) {
        return { ...folder, excludedRoomIds: folder.excludedRoomIds.filter((id) => id !== roomId) };
    }
    return {
        ...folder,
        excludedRoomIds: [...folder.excludedRoomIds, roomId],
        includedRoomIds: folder.includedRoomIds.filter((id) => id !== roomId),
    };
}

/** The folder as saved from the editor: trimmed name, a single-character emoji or none. */
export function finalizedFolder(folder: PsstFolder, firstGrapheme: (text: string) => string): PsstFolder {
    const emoji = folder.emoji ? firstGrapheme(folder.emoji.trim()) : "";
    return { ...folder, name: folder.name.trim(), emoji: emoji || undefined };
}
