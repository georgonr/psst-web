/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-04): topics — a group with `eu.macet.psst.topics` {"enabled":true} shows its threads as topic tabs.
 * Wire format identical to psst iOS (`Components/PsstRooms`, TopicCodec).
 *
 * A topic is a thread: its root is an `m.text` with the readable body "📌 <title>" and `eu.macet.psst.topic`
 * {"title","closed"}. Renaming and closing by the author are standard m.replace edits of the root (body "🔒 <title>"
 * when closed). Admins (who may send state) close any topic by listing its root event ID in `closed` of the
 * `eu.macet.psst.topics` state (IDs only, no titles). Replies are ordinary thread replies.
 */

import { isJsonObject, jsonBool, jsonStrings, type JsonObject, prefixChars, singleLine } from "../psstText";

export const PSST_TOPICS_EVENT_TYPE = "eu.macet.psst.topics";
export const PSST_TOPIC_KEY = "eu.macet.psst.topic";
export const PSST_TOPIC_OPEN_PREFIX = "📌 ";
export const PSST_TOPIC_CLOSED_PREFIX = "🔒 ";
export const PSST_TOPIC_MAX_TITLE_LENGTH = 80;

export interface PsstTopicsState {
    enabled: boolean;
    /** Topics closed by an admin (root event IDs). */
    closed: string[];
}

export function parseTopicsState(content: unknown): PsstTopicsState {
    if (!isJsonObject(content)) return { enabled: false, closed: [] };
    return {
        enabled: jsonBool(content["enabled"]) ?? false,
        closed: jsonStrings(content["closed"]).filter((id) => id.startsWith("$")),
    };
}

export function topicsStateContent(state: PsstTopicsState): JsonObject {
    const content: JsonObject = { enabled: state.enabled };
    if (state.closed.length > 0) content["closed"] = state.closed;
    return content;
}

export function settingTopicClosed(state: PsstTopicsState, closed: boolean, rootEventId: string): PsstTopicsState {
    const list = state.closed.filter((id) => id !== rootEventId);
    if (closed) list.push(rootEventId);
    return { ...state, closed: list };
}

export function normalizedTopicTitle(title: string): string {
    return prefixChars(singleLine(title), PSST_TOPIC_MAX_TITLE_LENGTH);
}

export function topicBody(title: string, closed: boolean): string {
    return (closed ? PSST_TOPIC_CLOSED_PREFIX : PSST_TOPIC_OPEN_PREFIX) + title;
}

/** The root message of a new topic. */
export function topicRootContent(title: string): JsonObject {
    const normalized = normalizedTopicTitle(title);
    return {
        msgtype: "m.text",
        body: topicBody(normalized, false),
        [PSST_TOPIC_KEY]: { title: normalized, closed: false },
    };
}

/** An m.replace edit of the root: rename and/or close / reopen. */
export function topicEditContent(rootEventId: string, title: string, closed: boolean): JsonObject {
    const normalized = normalizedTopicTitle(title);
    const newContent = {
        msgtype: "m.text",
        body: topicBody(normalized, closed),
        [PSST_TOPIC_KEY]: { title: normalized, closed },
    };
    return {
        "msgtype": "m.text",
        "body": "* " + topicBody(normalized, closed),
        "m.new_content": newContent,
        "m.relates_to": { rel_type: "m.replace", event_id: rootEventId },
    };
}

export interface PsstTopicFields {
    title: string;
    closed: boolean;
}

export function topicFields(content: unknown): PsstTopicFields | null {
    if (!isJsonObject(content)) return null;
    const topic = content[PSST_TOPIC_KEY];
    if (!isJsonObject(topic) || typeof topic["title"] !== "string") return null;
    const title = normalizedTopicTitle(topic["title"]);
    if (!title) return null;
    return { title, closed: jsonBool(topic["closed"]) ?? false };
}

/**
 * Title and closed flag of a root message: from its latest edit (`m.new_content`) when that is a valid topic, else
 * from the original. Null when the original is not a topic root.
 */
export function parseTopic(originalContent: unknown, latestEditContent?: unknown): PsstTopicFields | null {
    const base = topicFields(originalContent);
    if (!base) return null;
    if (isJsonObject(latestEditContent)) {
        const edited = topicFields(latestEditContent["m.new_content"]);
        if (edited) return edited;
    }
    return base;
}

export interface PsstTopic {
    rootEventId: string;
    title: string;
    closedByAuthor: boolean;
    closedByAdmin: boolean;
    senderId: string;
    createdAt: number;
    replyCount: number;
    lastActivity: number;
}

export function isTopicClosed(topic: PsstTopic): boolean {
    return topic.closedByAuthor || topic.closedByAdmin;
}

/** Open topics first, most recently active first; closed topics at the end. */
export function compareTopics(a: PsstTopic, b: PsstTopic): number {
    const ac = isTopicClosed(a);
    const bc = isTopicClosed(b);
    if (ac !== bc) return ac ? 1 : -1;
    if (a.lastActivity !== b.lastActivity) return b.lastActivity - a.lastActivity;
    return a.rootEventId < b.rootEventId ? -1 : a.rootEventId > b.rootEventId ? 1 : 0;
}

/** Whether the user may rename the topic (only its author: renaming is an edit of the root). */
export function canRenameTopic(topic: PsstTopic, ownUserId: string): boolean {
    return topic.senderId === ownUserId;
}

export function canToggleTopicClosed(topic: PsstTopic, ownUserId: string, canManageTopics: boolean): boolean {
    if (topic.closedByAdmin) return canManageTopics;
    return canRenameTopic(topic, ownUserId) || canManageTopics;
}
