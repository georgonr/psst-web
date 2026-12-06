/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-14): local message search — diacritics- and case-insensitive word-prefix search with filters
 * (chat / sender / photos / files / links), like iOS MessageSearchIndex.
 *
 * PSST (R-2701): the index is searched in memory; an observer (psstSearch.ts) persists every change encrypted in
 * IndexedDB (searchStore.ts), so it survives a reload. Nothing is stored in plaintext.
 */

import { containsLink, fold, snippet, tokens, type Snippet } from "../common/fold";

export type IndexedMessageKind =
    | "text"
    | "notice"
    | "emote"
    | "image"
    | "video"
    | "audio"
    | "voice"
    | "file"
    | "location"
    | "poll"
    | "sticker";

export type SearchCategory = "all" | "photos" | "files" | "links";
export const SEARCH_CATEGORIES: SearchCategory[] = ["all", "photos", "files", "links"];

const CATEGORY_KINDS: Partial<Record<SearchCategory, IndexedMessageKind[]>> = {
    photos: ["image", "video", "sticker"],
    files: ["file", "audio"],
};

export interface IndexedMessage {
    eventId: string;
    roomId: string;
    senderId: string;
    /** ms since 1970 (origin_server_ts) */
    ts: number;
    kind: IndexedMessageKind;
    /** The readable text (message body, or caption / file name of media). */
    body: string;
}

export interface SearchFilter {
    roomId?: string | null;
    senderId?: string | null;
    category?: SearchCategory;
}

export interface SearchHit {
    message: IndexedMessage;
    snippet: Snippet;
}

interface Row {
    message: IndexedMessage;
    words: string[];
    hasLink: boolean;
}

/** PSST (R-2701): told about every real change (used to persist the index). */
export interface SearchIndexObserver {
    onUpsert(message: IndexedMessage): void;
    onRemove(eventId: string): void;
}

export function sameMessage(a: IndexedMessage, b: IndexedMessage): boolean {
    return (
        a.eventId === b.eventId &&
        a.roomId === b.roomId &&
        a.senderId === b.senderId &&
        a.ts === b.ts &&
        a.kind === b.kind &&
        a.body === b.body
    );
}

export class MessageSearchIndex {
    private rows = new Map<string, Row>();
    private observer: SearchIndexObserver | null = null;

    public setObserver(observer: SearchIndexObserver | null): void {
        this.observer = observer;
    }

    public get count(): number {
        return this.rows.size;
    }

    public upsert(message: IndexedMessage): void {
        const existing = this.rows.get(message.eventId);
        if (existing && sameMessage(existing.message, message)) return; // re-indexing an unchanged event
        this.set(message);
        this.observer?.onUpsert(message);
    }

    /** PSST (R-2701): puts a row loaded from the persisted index (not reported to the observer). */
    public restore(message: IndexedMessage): void {
        this.set(message);
    }

    public get(eventId: string): IndexedMessage | undefined {
        return this.rows.get(eventId)?.message;
    }

    private set(message: IndexedMessage): void {
        this.rows.set(message.eventId, {
            message,
            words: tokens(message.body),
            hasLink: containsLink(message.body),
        });
    }

    public remove(eventId: string): void {
        if (this.rows.delete(eventId)) this.observer?.onRemove(eventId);
    }

    public has(eventId: string): boolean {
        return this.rows.has(eventId);
    }

    public removeRoom(roomId: string, upToTs?: number): void {
        for (const [id, row] of this.rows) {
            if (row.message.roomId === roomId && (upToTs === undefined || row.message.ts <= upToTs)) this.remove(id);
        }
    }

    /** Empties the memory only (the persisted index stays; logout deletes it separately). */
    public wipe(): void {
        this.rows.clear();
    }

    /**
     * Every word of the query must be a prefix of a word of the message ("cak lub" finds "Čakám na Ľuboša").
     * An empty query with a non-empty filter lists the newest matching messages.
     */
    public search(query: string, filter: SearchFilter = {}, limit = 100): SearchHit[] {
        const needles = tokens(query);
        const category = filter.category ?? "all";
        if (needles.length === 0 && !filter.roomId && !filter.senderId && category === "all") return [];
        const kinds = CATEGORY_KINDS[category];
        const hits: Row[] = [];
        for (const row of this.rows.values()) {
            const m = row.message;
            if (filter.roomId && m.roomId !== filter.roomId) continue;
            if (filter.senderId && m.senderId !== filter.senderId) continue;
            if (kinds && !kinds.includes(m.kind)) continue;
            if (category === "links" && !row.hasLink) continue;
            if (!needles.every((n) => row.words.some((w) => w.startsWith(n)))) continue;
            hits.push(row);
        }
        hits.sort((a, b) => b.message.ts - a.message.ts);
        return hits.slice(0, limit).map((row) => ({ message: row.message, snippet: snippet(row.message.body, query) }));
    }

    /** Rooms that have indexed messages. */
    public roomIds(): string[] {
        return [...new Set([...this.rows.values()].map((r) => r.message.roomId))];
    }

    /** Senders in a room (or everywhere). */
    public senderIds(roomId?: string | null): string[] {
        const out = new Set<string>();
        for (const row of this.rows.values())
            if (!roomId || row.message.roomId === roomId) out.add(row.message.senderId);
        return [...out];
    }
}

/** For tests and callers: the folded form used for matching. */
export const foldForSearch = fold;
