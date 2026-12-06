/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/** PSST (R-2612, L2-02, L2-03): channels on top of the js-sdk — creation, anchors, comments, reactions. */

import { EventType, type MatrixClient, type MatrixEvent, RelationType, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { _t } from "../../languageHandler";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import {
    anchorContent,
    canonicalAnchors,
    channelDiscussionStateContent,
    channelInviteLink,
    channelRoomCreateOptions,
    channelServerName,
    channelStateContent,
    discussionRoomCreateOptions,
    normalizedAlias,
    parseChannelDiscussionState,
    parseChannelPostRef,
    parseChannelState,
    PSST_CHANNEL_DISCUSSION_EVENT_TYPE,
    PSST_CHANNEL_EVENT_TYPE,
    PSST_CHANNEL_STATE_VERSION,
    type PsstChannelAnchor,
    type PsstChannelCreationRequest,
    type PsstChannelDiscussionState,
    type PsstChannelState,
    type PsstChannelValidationError,
    type PsstReactionCount,
    sortedReactions,
    validateChannelRequest,
} from "./channels";
import { withForwardSource } from "./forwardedFrom";
import { isNoForwardRoom } from "../organize/noForward";

export function channelStateOfRoom(room: Room | null | undefined): PsstChannelState | null {
    return parseChannelState(room?.currentState.getStateEvents(PSST_CHANNEL_EVENT_TYPE, "")?.getContent());
}

export function discussionStateOfRoom(room: Room | null | undefined): PsstChannelDiscussionState | null {
    return parseChannelDiscussionState(
        room?.currentState.getStateEvents(PSST_CHANNEL_DISCUSSION_EVENT_TYPE, "")?.getContent(),
    );
}

export type PsstChannelCreationResult =
    | { ok: true; channelRoomId: string; discussionRoomId: string; link: string }
    | { ok: false; error: "invalid" | "channel_room_failed" | "discussion_room_failed" | "linking_failed" };

/**
 * 1. channel room, 2. discussion room restricted to channel members, 3. `eu.macet.psst.channel` in the channel,
 * 4. `eu.macet.psst.channel_discussion` in the discussion room.
 */
export async function createChannel(
    client: MatrixClient,
    request: PsstChannelCreationRequest,
): Promise<PsstChannelCreationResult> {
    const errors: PsstChannelValidationError[] = validateChannelRequest(request);
    if (errors.length > 0) return { ok: false, error: "invalid" };

    let channelRoomId: string;
    try {
        channelRoomId = (await client.createRoom(channelRoomCreateOptions(request))).room_id;
    } catch {
        return { ok: false, error: "channel_room_failed" };
    }
    const name = request.name.trim();
    let discussionRoomId: string;
    try {
        discussionRoomId = (
            await client.createRoom(
                discussionRoomCreateOptions(channelRoomId, {
                    name: _t("psst_rooms|channel_discussion_room_name", { name }),
                    topic: _t("psst_rooms|channel_discussion_room_topic", { name }),
                }),
            )
        ).room_id;
    } catch {
        return { ok: false, error: "discussion_room_failed" };
    }
    const server = channelServerName(request);
    const via = [server];
    try {
        await client.sendStateEvent(
            channelRoomId,
            PSST_CHANNEL_EVENT_TYPE as never,
            channelStateContent({ version: PSST_CHANNEL_STATE_VERSION, discussionRoomId, via }) as never,
            "",
        );
        await client.sendStateEvent(
            discussionRoomId,
            PSST_CHANNEL_DISCUSSION_EVENT_TYPE as never,
            channelDiscussionStateContent({ version: PSST_CHANNEL_STATE_VERSION, channelRoomId, via }) as never,
            "",
        );
    } catch {
        return { ok: false, error: "linking_failed" };
    }
    const alias = normalizedAlias(request);
    return {
        ok: true,
        channelRoomId,
        discussionRoomId,
        link: channelInviteLink(channelRoomId, alias ? `#${alias}:${server}` : undefined, server),
    };
}

/** The anchors in the loaded discussion room timeline and its thread roots. */
export function anchorsInDiscussion(discussion: Room): PsstChannelAnchor[] {
    const anchors: PsstChannelAnchor[] = [];
    const seen = new Set<string>();
    const consider = (ev: MatrixEvent | undefined | null): void => {
        const id = ev?.getId();
        if (!ev || !id || seen.has(id) || ev.isRedacted()) return;
        seen.add(id);
        const post = parseChannelPostRef(ev.getOriginalContent());
        if (post) anchors.push({ eventId: id, post, timestamp: ev.getTs() });
    };
    for (const thread of discussion.getThreads()) consider(thread.rootEvent);
    for (const ev of discussion.getLiveTimeline().getEvents()) consider(ev);
    return anchors;
}

export interface PsstPostSummary {
    anchorEventId?: string;
    commentCount: number;
    reactions: PsstReactionCount[];
}

/** What psst shows under a channel post. */
export function postSummary(
    discussion: Room | null | undefined,
    channelRoomId: string,
    postEventId: string,
): PsstPostSummary {
    if (!discussion) return { commentCount: 0, reactions: [] };
    const anchor = canonicalAnchors(anchorsInDiscussion(discussion), channelRoomId).get(postEventId);
    if (!anchor) return { commentCount: 0, reactions: [] };
    const thread = discussion.getThread(anchor.eventId);
    // PSST (R-2701, B4): the count is the thread summary of the anchor — the live thread when the js-sdk has it, else
    // the server's aggregation (`unsigned.m.relations.m.thread.count`) on the anchor event.
    const anchorEvent = thread?.rootEvent ?? discussion.findEventById(anchor.eventId);
    const serverCount = anchorEvent?.getServerAggregatedRelation<{ count?: number }>(RelationType.Thread)?.count;
    const commentCount = thread ? thread.length : typeof serverCount === "number" ? serverCount : 0;
    const me = discussion.client.getUserId();
    const relations = discussion
        .getUnfilteredTimelineSet()
        .relations.getChildEventsForEvent(anchor.eventId, RelationType.Annotation, EventType.Reaction);
    const reactions: PsstReactionCount[] = (relations?.getSortedAnnotationsByKey() ?? []).map(([key, events]) => {
        const live = [...events].filter((e) => !e.isRedacted());
        return { key, count: live.length, includesMe: live.some((e) => e.getSender() === me) };
    });
    return { anchorEventId: anchor.eventId, commentCount, reactions: sortedReactions(reactions) };
}

/** Joins the discussion room if the user isn't a member yet; returns the room when the user is a member. */
export async function ensureDiscussionJoined(client: MatrixClient, channel: PsstChannelState): Promise<Room | null> {
    const id = channel.discussionRoomId;
    if (!id) return null;
    const existing = client.getRoom(id);
    if (existing?.getMyMembership() === KnownMembership.Join) return existing;
    const room = await client.joinRoom(id, { viaServers: channel.via });
    return room;
}

/** The anchor of a post, created in the discussion room when there is none yet. */
export async function ensureAnchor(
    client: MatrixClient,
    channelRoom: Room,
    post: MatrixEvent,
): Promise<{ discussion: Room; anchorEventId: string } | null> {
    const channel = channelStateOfRoom(channelRoom);
    const postId = post.getId();
    if (!channel || !postId) return null;
    const discussion = await ensureDiscussionJoined(client, channel);
    if (!discussion) return null;
    const existing = postSummary(discussion, channelRoom.roomId, postId).anchorEventId;
    if (existing) return { discussion, anchorEventId: existing };
    const via = channel.via.length > 0 ? channel.via : [client.getDomain() ?? "psst.pro"];
    const body = typeof post.getContent()["body"] === "string" ? (post.getContent()["body"] as string) : "";
    const content = anchorContent({ eventId: postId, body }, channelRoom.roomId, via, (excerpt, link) =>
        _t("psst_rooms|channel_anchor_body", { channel: channelRoom.name, excerpt, link }),
    );
    const { event_id: anchorEventId } = await client.sendMessage(discussion.roomId, null, content as never);
    return { discussion, anchorEventId };
}

/** Adds or removes the own reaction `key` on the anchor of a post (= on the post). */
export async function toggleAnchorReaction(
    client: MatrixClient,
    discussion: Room,
    anchorEventId: string,
    key: string,
): Promise<void> {
    const relations = discussion
        .getUnfilteredTimelineSet()
        .relations.getChildEventsForEvent(anchorEventId, RelationType.Annotation, EventType.Reaction);
    const mine = relations?.getAnnotationsBySender()?.[client.getSafeUserId()];
    const existing = mine ? [...mine].find((e) => !e.isRedacted() && e.getRelation()?.key === key) : undefined;
    if (existing?.getId()) {
        await client.redactEvent(discussion.roomId, existing.getId()!);
        return;
    }
    await client.sendEvent(discussion.roomId, EventType.Reaction, {
        "m.relates_to": { rel_type: RelationType.Annotation, event_id: anchorEventId, key },
    });
}

/** Whether the event is a post of a psst channel (with a linked discussion room) that gets the comments footer. */
export function isPsstChannelPost(ev: MatrixEvent): boolean {
    if (ev.isState() || ev.isRedacted() || ev.isRelation() || ev.getType() === EventType.Reaction) return false;
    const id = ev.getId();
    if (!id || id.startsWith("~")) return false;
    const roomId = ev.getRoomId();
    const client = MatrixClientPeg.get();
    if (!roomId || !client) return false;
    return !!channelStateOfRoom(client.getRoom(roomId))?.discussionRoomId;
}

/**
 * PSST (R-2701, B3): the content to forward for an event — for a post of a channel (without no-forwarding) the
 * original content plus `eu.macet.psst.forwarded_from` (and the readable footer for text); otherwise unchanged.
 */
export function forwardContentWithSource(
    client: MatrixClient,
    event: MatrixEvent,
    content: Record<string, unknown>,
): Record<string, unknown> {
    const room = client.getRoom(event.getRoomId());
    const channel = channelStateOfRoom(room);
    const eventId = event.getId();
    if (!room || !channel || !eventId || eventId.startsWith("~") || isNoForwardRoom(room)) return content;
    if (event.getType() !== EventType.RoomMessage) return content;
    const via = channel.via.length > 0 ? channel.via : [client.getDomain() ?? "psst.pro"];
    return withForwardSource(content, { eventId, roomId: room.roomId, via }, room.name);
}
