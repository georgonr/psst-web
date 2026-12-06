/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-02, L2-03): channels — wire format identical to psst iOS (`Components/PsstRooms`, ChannelCodec).
 *
 * A psst channel is TWO end-to-end encrypted rooms:
 *   channel room     only admins / moderators post (events_default 50 — in an E2EE room every message, reaction and
 *                    thread reply is `m.room.encrypted`, so members can send nothing there at all)
 *   discussion room  members comment and react (events_default 0); join rule `restricted` to channel members
 * Linking state (IDs only, state is not encrypted):
 *   `eu.macet.psst.channel`            {"version":1,"discussion_room":"!d…","via":["psst.pro"]}  (channel room)
 *   `eu.macet.psst.channel_discussion` {"version":1,"channel_room":"!c…","via":["psst.pro"]}     (discussion room)
 * For a commented / reacted post an "anchor" `m.text` is posted (by the first commenter) into the discussion room with a
 * readable body and `eu.macet.psst.channel_post` {room_id, event_id}. Comments are standard thread replies to the
 * anchor, reactions standard `m.reaction` annotations of it. Earliest anchor (then smaller event ID) wins.
 */

import { type ICreateRoomOpts, type ICreateRoomStateEvent, Preset, Visibility } from "matrix-js-sdk/src/matrix";

import PsstPermalinkConstructor from "../../utils/permalinks/PsstPermalinkConstructor";
import { excerpt, isJsonObject, jsonInt, jsonStrings, type JsonObject, serverNameOfUserId } from "../psstText";

export const PSST_CHANNEL_EVENT_TYPE = "eu.macet.psst.channel";
export const PSST_CHANNEL_DISCUSSION_EVENT_TYPE = "eu.macet.psst.channel_discussion";
export const PSST_CHANNEL_POST_KEY = "eu.macet.psst.channel_post";
export const PSST_CHANNEL_STATE_VERSION = 1;
/** Power level a user needs to post in the channel room. */
export const PSST_CHANNEL_POSTER_LEVEL = 50;

export interface PsstChannelState {
    version: number;
    discussionRoomId?: string;
    via: string[];
}

export interface PsstChannelDiscussionState {
    version: number;
    channelRoomId: string;
    via: string[];
}

/** Reads `eu.macet.psst.channel`; an empty content (state "removed") is not a channel. */
export function parseChannelState(content: unknown): PsstChannelState | null {
    if (!isJsonObject(content)) return null;
    const version = jsonInt(content["version"]);
    if (version === undefined || version < 1) return null;
    const discussion = content["discussion_room"];
    return {
        version,
        discussionRoomId: typeof discussion === "string" && discussion.startsWith("!") ? discussion : undefined,
        via: jsonStrings(content["via"]),
    };
}

export function channelStateContent(state: PsstChannelState): JsonObject {
    const content: JsonObject = { version: state.version };
    if (state.discussionRoomId) content["discussion_room"] = state.discussionRoomId;
    if (state.via.length > 0) content["via"] = state.via;
    return content;
}

export function parseChannelDiscussionState(content: unknown): PsstChannelDiscussionState | null {
    if (!isJsonObject(content)) return null;
    const version = jsonInt(content["version"]);
    const channel = content["channel_room"];
    if (version === undefined || version < 1 || typeof channel !== "string" || !channel.startsWith("!")) return null;
    return { version, channelRoomId: channel, via: jsonStrings(content["via"]) };
}

export function channelDiscussionStateContent(state: PsstChannelDiscussionState): JsonObject {
    const content: JsonObject = { version: state.version, channel_room: state.channelRoomId };
    if (state.via.length > 0) content["via"] = state.via;
    return content;
}

// ----- Creation -----

export type PsstChannelAccess = "public_link" | "invite_only";

export interface PsstChannelCreationRequest {
    name: string;
    topic: string;
    access: PsstChannelAccess;
    aliasLocalPart: string;
    creatorUserId: string;
    /**
     * PSST (R-2701): the community (space) the channel is created in. A channel that is not "anyone with the link"
     * is then `restricted` to the members of that space instead of `invite` (the announcements channel too).
     */
    communityRoomId?: string;
}

export type PsstChannelValidationError = "missing_name" | "invalid_alias";

export function channelServerName(request: PsstChannelCreationRequest): string {
    return serverNameOfUserId(request.creatorUserId) ?? "psst.pro";
}

/** Lower-cased alias local part, undefined when empty. */
export function normalizedAlias(request: PsstChannelCreationRequest): string | undefined {
    const alias = request.aliasLocalPart.trim().toLowerCase();
    return alias.length > 0 ? alias : undefined;
}

/** Matrix room alias local parts psst accepts: lower case letters, digits and `. _ = -`, at most 64 characters. */
export function isValidAliasLocalPart(alias: string): boolean {
    return alias.length > 0 && alias.length <= 64 && /^[a-z0-9._=-]+$/.test(alias);
}

/** A suggested alias local part for a channel name ("Novinky Bratislava" → "novinky-bratislava"). */
export function suggestedAlias(name: string): string {
    const folded = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    let result = "";
    let lastWasDash = false;
    for (const ch of folded) {
        if (/^[a-z0-9]$/.test(ch)) {
            result += ch;
            lastWasDash = false;
        } else if (!lastWasDash && result.length > 0) {
            result += "-";
            lastWasDash = true;
        }
    }
    result = result.replace(/-+$/, "");
    return result.slice(0, 64);
}

export function validateChannelRequest(request: PsstChannelCreationRequest): PsstChannelValidationError[] {
    const errors: PsstChannelValidationError[] = [];
    if (request.name.trim().length === 0) errors.push("missing_name");
    const alias = normalizedAlias(request);
    if (alias !== undefined && !isValidAliasLocalPart(alias)) errors.push("invalid_alias");
    return errors;
}

const ENCRYPTION_STATE: ICreateRoomStateEvent = {
    type: "m.room.encryption",
    state_key: "",
    content: { algorithm: "m.megolm.v1.aes-sha2" },
};

const SHARED_HISTORY_STATE: ICreateRoomStateEvent = {
    type: "m.room.history_visibility",
    state_key: "",
    content: { history_visibility: "shared" },
};

/** The channel room: E2EE, only level ≥ 50 can send anything message-like (incl. m.room.encrypted, m.reaction). */
export function channelRoomCreateOptions(request: PsstChannelCreationRequest): ICreateRoomOpts {
    const isPublic = request.access === "public_link";
    const topic = request.topic.trim();
    const alias = normalizedAlias(request);
    const options: ICreateRoomOpts = {
        name: request.name.trim(),
        preset: isPublic ? Preset.PublicChat : Preset.PrivateChat,
        // never listed in the room directory
        visibility: Visibility.Private,
        initial_state: [
            ENCRYPTION_STATE,
            SHARED_HISTORY_STATE,
            {
                type: "m.room.join_rules",
                state_key: "",
                content: isPublic
                    ? { join_rule: "public" }
                    : request.communityRoomId
                      ? restrictedJoinRuleContent(request.communityRoomId)
                      : { join_rule: "invite" },
            },
        ],
        power_level_content_override: {
            users_default: 0,
            events_default: PSST_CHANNEL_POSTER_LEVEL,
            state_default: 50,
            ban: 50,
            kick: 50,
            redact: 50,
            invite: isPublic ? 0 : 50,
            events: {
                "m.room.encrypted": PSST_CHANNEL_POSTER_LEVEL,
                "m.room.message": PSST_CHANNEL_POSTER_LEVEL,
                "m.reaction": PSST_CHANNEL_POSTER_LEVEL,
                "m.call.member": 100,
                "org.matrix.msc3401.call.member": 100,
            },
        },
    };
    if (topic) options.topic = topic;
    if (alias) options.room_alias_name = alias;
    return options;
}

/** The discussion room: E2EE, members comment and react, only channel members can join. */
export function discussionRoomCreateOptions(
    channelRoomId: string,
    texts: { name: string; topic: string },
): ICreateRoomOpts {
    return {
        name: texts.name,
        topic: texts.topic,
        preset: Preset.PrivateChat,
        visibility: Visibility.Private,
        initial_state: [
            ENCRYPTION_STATE,
            SHARED_HISTORY_STATE,
            {
                type: "m.room.join_rules",
                state_key: "",
                content: restrictedJoinRuleContent(channelRoomId),
            },
        ],
        power_level_content_override: {
            users_default: 0,
            events_default: 0,
            state_default: 50,
            invite: 50,
            events: {
                "m.call.member": 100,
                "org.matrix.msc3401.call.member": 100,
            },
        },
    };
}

const psstLinks = new PsstPermalinkConstructor();

/** The shareable psst.pro link: by address when there is one, otherwise by room ID with `via`. */
export function channelInviteLink(roomId: string, canonicalAlias: string | undefined, serverName: string): string {
    if (canonicalAlias) return psstLinks.forRoom(canonicalAlias);
    return psstLinks.forRoom(roomId, [serverName]);
}

/**
 * PSST (R-2701): `m.room.join_rules` content that lets members of `roomId` (a community space or a channel) join.
 */
export function restrictedJoinRuleContent(roomId: string): JsonObject {
    return { join_rule: "restricted", allow: [{ type: "m.room_membership", room_id: roomId }] };
}

// ----- Discussion room events -----

export interface PsstChannelPostRef {
    roomId: string;
    eventId: string;
}

export function parseChannelPostRef(content: unknown): PsstChannelPostRef | null {
    if (!isJsonObject(content)) return null;
    const ref = content[PSST_CHANNEL_POST_KEY];
    if (!isJsonObject(ref)) return null;
    const roomId = ref["room_id"];
    const eventId = ref["event_id"];
    if (typeof roomId !== "string" || !roomId.startsWith("!")) return null;
    if (typeof eventId !== "string" || !eventId.startsWith("$")) return null;
    return { roomId, eventId };
}

/**
 * The anchor message for a channel post in the discussion room (m.room.message, readable in every client).
 * `formatBody` gives the localized body ("💬 Comments on a post in %(channel)s: “%(excerpt)s”\n%(link)s").
 */
export function anchorContent(
    post: { eventId: string; body: string },
    channelRoomId: string,
    via: string[],
    formatBody: (excerptText: string, link: string) => string,
): JsonObject {
    const link = psstLinks.forEvent(channelRoomId, post.eventId, via);
    return {
        msgtype: "m.text",
        body: formatBody(excerpt(post.body), link),
        [PSST_CHANNEL_POST_KEY]: { room_id: channelRoomId, event_id: post.eventId },
    };
}

/** A comment: a standard thread reply to the anchor (with the reply fallback for clients without threads). */
export function commentContent(body: string, anchorEventId: string, latestThreadEventId?: string): JsonObject {
    return {
        "msgtype": "m.text",
        "body": body,
        "m.relates_to": {
            "rel_type": "m.thread",
            "event_id": anchorEventId,
            "is_falling_back": true,
            "m.in_reply_to": { event_id: latestThreadEventId ?? anchorEventId },
        },
    };
}

export interface PsstChannelAnchor {
    eventId: string;
    post: PsstChannelPostRef;
    timestamp: number;
}

/**
 * The canonical anchor per channel post (post event ID → anchor). When two people created an anchor for the same post
 * at the same time, the earliest anchor (then the smaller event ID) wins.
 */
export function canonicalAnchors(anchors: PsstChannelAnchor[], channelRoomId: string): Map<string, PsstChannelAnchor> {
    const result = new Map<string, PsstChannelAnchor>();
    for (const anchor of anchors) {
        if (anchor.post.roomId !== channelRoomId) continue;
        const existing = result.get(anchor.post.eventId);
        if (
            !existing ||
            anchor.timestamp < existing.timestamp ||
            (anchor.timestamp === existing.timestamp && anchor.eventId < existing.eventId)
        ) {
            result.set(anchor.post.eventId, anchor);
        }
    }
    return result;
}

export interface PsstReactionCount {
    key: string;
    count: number;
    includesMe: boolean;
}

/** Most used first, then by key. Zero counts dropped. */
export function sortedReactions(reactions: PsstReactionCount[]): PsstReactionCount[] {
    return reactions
        .filter((r) => r.count > 0)
        .sort((a, b) => (a.count !== b.count ? b.count - a.count : a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

export const PSST_CHANNEL_QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
