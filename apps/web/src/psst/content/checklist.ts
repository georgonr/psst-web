/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-08): checklist message — wire format identical to psst iOS (`Components/PsstContent`,
 * PsstChecklist + PsstChecklistAggregator).
 *
 * A checklist is an ordinary `m.room.message` / `m.text` with a readable `body` (+ HTML `formatted_body`) and one extra
 * top-level content field:
 *   "eu.macet.psst.checklist": {"id":"…","title":"…","items":[{"id":"…","text":"…"}],"allow_others_to_add":false}
 * Ticks and additions are reactions (`m.reaction` annotations) on the checklist event, keyed by readable text:
 *   "✅ <item text>"  tick (toggle = send / redact the own reaction)
 *   "➕ <item text>"  add an item (counted from the author always, from others only when allow_others_to_add)
 */

import { escapeHtml, isJsonObject, type JsonObject, LINE_BREAKS, prefixChars, trimSpaces } from "../psstText";

export const PSST_CHECKLIST_KEY = "eu.macet.psst.checklist";
export const PSST_CHECKLIST_TICK_PREFIX = "✅ ";
export const PSST_CHECKLIST_ADD_PREFIX = "➕ ";
export const PSST_CHECKLIST_MAX_ITEMS = 50;
export const PSST_CHECKLIST_MAX_ITEM_LENGTH = 100;
export const PSST_CHECKLIST_MAX_TITLE_LENGTH = 120;

export interface PsstChecklistItem {
    id: string;
    text: string;
}

export interface PsstChecklist {
    id: string;
    title: string;
    items: PsstChecklistItem[];
    allowOthersToAdd: boolean;
}

export function newChecklistId(): string {
    const uuid =
        typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`;
    return uuid.replace(/-/g, "").slice(0, 12).toLowerCase();
}

/** Single line, trimmed, at most 100 characters (reaction keys must stay short and unambiguous). */
export function normalizedItemText(raw: string): string {
    const oneLine = raw.split(LINE_BREAKS).join(" ");
    return prefixChars(trimSpaces(oneLine), PSST_CHECKLIST_MAX_ITEM_LENGTH);
}

/** Builds a checklist from user input: trims, drops empty and duplicate (case-insensitive) items, caps lengths. */
export function makeChecklist(title: string, itemTexts: string[], allowOthersToAdd: boolean): PsstChecklist | null {
    const seen = new Set<string>();
    const items: PsstChecklistItem[] = [];
    for (const raw of itemTexts) {
        const text = normalizedItemText(raw);
        if (!text || seen.has(text.toLowerCase())) continue;
        seen.add(text.toLowerCase());
        items.push({ id: newChecklistId(), text });
        if (items.length === PSST_CHECKLIST_MAX_ITEMS) break;
    }
    if (items.length === 0) return null;
    return {
        id: newChecklistId(),
        title: prefixChars(title.trim(), PSST_CHECKLIST_MAX_TITLE_LENGTH),
        items,
        allowOthersToAdd,
    };
}

export const tickKey = (text: string): string => PSST_CHECKLIST_TICK_PREFIX + text;
export const addKey = (text: string): string => PSST_CHECKLIST_ADD_PREFIX + text;

/** Plain `body`: "📋 Title" (only when there is a title) followed by one "☐ item" line per item. */
export function checklistBody(checklist: PsstChecklist): string {
    const lines: string[] = [];
    if (checklist.title) lines.push("📋 " + checklist.title);
    for (const item of checklist.items) lines.push("☐ " + item.text);
    return lines.join("\n");
}

/** HTML `formatted_body`. */
export function checklistFormattedBody(checklist: PsstChecklist): string {
    let html = "";
    if (checklist.title) html += `<p><strong>📋 ${escapeHtml(checklist.title)}</strong></p>`;
    html += "<ul>" + checklist.items.map((item) => `<li>☐ ${escapeHtml(item.text)}</li>`).join("") + "</ul>";
    return html;
}

/** The full message content as sent. */
export function checklistContent(checklist: PsstChecklist): JsonObject {
    return {
        msgtype: "m.text",
        body: checklistBody(checklist),
        format: "org.matrix.custom.html",
        formatted_body: checklistFormattedBody(checklist),
        [PSST_CHECKLIST_KEY]: {
            id: checklist.id,
            title: checklist.title,
            items: checklist.items.map((item) => ({ id: item.id, text: item.text })),
            allow_others_to_add: checklist.allowOthersToAdd,
        },
    };
}

/** Reads the checklist from a message content; null for anything that is not a valid checklist. */
export function decodeChecklist(content: unknown): PsstChecklist | null {
    if (!isJsonObject(content)) return null;
    const raw = content[PSST_CHECKLIST_KEY];
    if (!isJsonObject(raw) || typeof raw["id"] !== "string") return null;
    // Like Swift's Decodable with `try?` per field: wrong types fall back to the defaults, a broken item array → [].
    let rawItems: PsstChecklistItem[] = [];
    if (Array.isArray(raw["items"])) {
        const all = raw["items"];
        const valid = all.every((i) => isJsonObject(i) && typeof i["id"] === "string" && typeof i["text"] === "string");
        rawItems = valid ? (all as { id: string; text: string }[]).map((i) => ({ id: i.id, text: i.text })) : [];
    }
    const seen = new Set<string>();
    const items: PsstChecklistItem[] = [];
    for (const item of rawItems) {
        const text = normalizedItemText(item.text);
        if (!text || seen.has(text.toLowerCase())) continue;
        seen.add(text.toLowerCase());
        items.push({ id: item.id, text });
    }
    if (items.length === 0) return null;
    return {
        id: raw["id"],
        title: prefixChars(typeof raw["title"] === "string" ? raw["title"] : "", PSST_CHECKLIST_MAX_TITLE_LENGTH),
        items: items.slice(0, PSST_CHECKLIST_MAX_ITEMS),
        allowOthersToAdd: typeof raw["allow_others_to_add"] === "boolean" ? raw["allow_others_to_add"] : false,
    };
}

// ----- Aggregation -----

export interface PsstReactionSender {
    userId: string;
    ts: number;
}

/** One aggregated reaction: key + who / when. */
export interface PsstReaction {
    key: string;
    senders: PsstReactionSender[];
}

export interface PsstChecklistItemState {
    id: string;
    text: string;
    /** Set for items added after creation (via a "➕ text" reaction). */
    addedBy?: string;
    addedAt?: number;
    /** Oldest first. */
    ticks: PsstReactionSender[];
}

export interface PsstChecklistState {
    checklist: PsstChecklist;
    authorId: string;
    items: PsstChecklistItemState[];
    /** Reaction keys represented in the checklist itself; hidden from the normal reaction row. */
    consumedReactionKeys: Set<string>;
}

export const isItemDone = (item: PsstChecklistItemState): boolean => item.ticks.length > 0;
export const isItemTickedBy = (item: PsstChecklistItemState, userId: string): boolean =>
    item.ticks.some((t) => t.userId === userId);
export const doneCount = (state: PsstChecklistState): number => state.items.filter(isItemDone).length;

export function canAddToChecklist(state: PsstChecklistState, userId: string): boolean {
    return userId === state.authorId || state.checklist.allowOthersToAdd;
}

/** Whether `text` would be a new, valid item. */
export function canAddItemText(state: PsstChecklistState, text: string): boolean {
    const normalized = normalizedItemText(text);
    return (
        normalized.length > 0 &&
        state.items.length < PSST_CHECKLIST_MAX_ITEMS &&
        !state.items.some((i) => i.text.toLowerCase() === normalized.toLowerCase())
    );
}

/** The reaction key the user sends to add `text`, null when not allowed / invalid. */
export function addReactionKey(state: PsstChecklistState, text: string, userId: string): string | null {
    if (!canAddToChecklist(state, userId) || !canAddItemText(state, text)) return null;
    return addKey(normalizedItemText(text));
}

function compareStrings(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

export function aggregateChecklist(
    checklist: PsstChecklist,
    authorId: string,
    reactions: PsstReaction[],
): PsstChecklistState {
    const consumed = new Set<string>();
    const texts = new Set(checklist.items.map((i) => i.text.toLowerCase()));

    // 1. additions, ordered by the earliest valid adder
    const additions: { text: string; sender: PsstReactionSender }[] = [];
    for (const reaction of reactions) {
        if (!reaction.key.startsWith(PSST_CHECKLIST_ADD_PREFIX)) continue;
        const text = normalizedItemText(reaction.key.slice(PSST_CHECKLIST_ADD_PREFIX.length));
        const valid = reaction.senders
            .filter((s) => s.userId === authorId || checklist.allowOthersToAdd)
            .sort((a, b) => a.ts - b.ts);
        if (!text || valid.length === 0) continue;
        consumed.add(reaction.key);
        additions.push({ text, sender: valid[0] });
    }
    additions.sort((a, b) =>
        a.sender.ts !== b.sender.ts ? a.sender.ts - b.sender.ts : compareStrings(a.text, b.text),
    );

    const itemStates: { id: string; text: string; addedBy?: string; addedAt?: number }[] = checklist.items.map((i) => ({
        id: i.id,
        text: i.text,
    }));
    for (const addition of additions) {
        if (itemStates.length >= PSST_CHECKLIST_MAX_ITEMS) break;
        const lower = addition.text.toLowerCase();
        if (texts.has(lower)) continue; // already an item: just consumed
        texts.add(lower);
        itemStates.push({
            id: "add:" + addition.text,
            text: addition.text,
            addedBy: addition.sender.userId,
            addedAt: addition.sender.ts,
        });
    }

    // 2. ticks: "✅ text" matching an item (case-insensitive)
    const known = new Set(itemStates.map((i) => i.text.toLowerCase()));
    const ticksByText = new Map<string, PsstReactionSender[]>();
    for (const reaction of reactions) {
        if (!reaction.key.startsWith(PSST_CHECKLIST_TICK_PREFIX)) continue;
        const text = normalizedItemText(reaction.key.slice(PSST_CHECKLIST_TICK_PREFIX.length)).toLowerCase();
        if (!known.has(text) || reaction.senders.length === 0) continue;
        consumed.add(reaction.key);
        ticksByText.set(text, [...(ticksByText.get(text) ?? []), ...reaction.senders]);
    }

    const items = itemStates.map((item) => ({
        ...item,
        ticks: [...(ticksByText.get(item.text.toLowerCase()) ?? [])].sort((a, b) => a.ts - b.ts),
    }));
    return { checklist, authorId, items, consumedReactionKeys: consumed };
}
