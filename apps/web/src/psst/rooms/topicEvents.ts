/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/** PSST (R-2612, L2-04): topics on top of js-sdk rooms and threads. */

import { EventType, type MatrixClient, type MatrixEvent, type Room } from "matrix-js-sdk/src/matrix";

import {
    compareTopics,
    parseTopic,
    parseTopicsState,
    PSST_TOPICS_EVENT_TYPE,
    type PsstTopic,
    type PsstTopicsState,
    topicEditContent,
    topicRootContent,
    topicsStateContent,
    settingTopicClosed,
} from "./topics";

export function topicsStateOfRoom(room: Room): PsstTopicsState {
    return parseTopicsState(room.currentState.getStateEvents(PSST_TOPICS_EVENT_TYPE, "")?.getContent());
}

export function canManageTopics(room: Room, client: MatrixClient): boolean {
    return room.currentState.mayClientSendStateEvent(PSST_TOPICS_EVENT_TYPE, client);
}

/** Title / closed of a root event (latest edit by its author applied), null when it is not a topic root. */
export function topicOfEvent(ev: MatrixEvent): ReturnType<typeof parseTopic> {
    if (ev.isRedacted() || ev.getType() !== EventType.RoomMessage) return null;
    return parseTopic(ev.getOriginalContent(), ev.replacingEvent()?.getContent());
}

/**
 * The topics of a room: thread roots known to the js-sdk plus topic roots in the loaded live timeline (a new topic
 * without replies has no thread yet). Sorted for the tabs (open first, most recently active first).
 */
export function collectTopics(room: Room, state: PsstTopicsState = topicsStateOfRoom(room)): PsstTopic[] {
    const closed = new Set(state.closed);
    const byId = new Map<string, PsstTopic>();
    const consider = (ev: MatrixEvent | undefined | null): void => {
        const id = ev?.getId();
        if (!ev || !id || byId.has(id)) return;
        if (ev.threadRootId && ev.threadRootId !== id) return; // a reply, not a root
        const fields = topicOfEvent(ev);
        if (!fields) return;
        const thread = room.getThread(id);
        const lastReplyTs = thread?.replyToEvent?.getTs();
        byId.set(id, {
            rootEventId: id,
            title: fields.title,
            closedByAuthor: fields.closed,
            closedByAdmin: closed.has(id),
            senderId: ev.getSender() ?? "",
            createdAt: ev.getTs(),
            replyCount: Math.max(thread?.length ?? 0, 0),
            lastActivity: Math.max(lastReplyTs ?? 0, ev.getTs()),
        });
    };
    for (const thread of room.getThreads()) consider(thread.rootEvent);
    for (const ev of room.getLiveTimeline().getEvents()) consider(ev);
    return [...byId.values()].sort(compareTopics);
}

export async function createTopic(client: MatrixClient, roomId: string, title: string): Promise<string> {
    const { event_id: eventId } = await client.sendMessage(roomId, null, topicRootContent(title) as never);
    return eventId;
}

export async function editTopic(
    client: MatrixClient,
    roomId: string,
    topic: PsstTopic,
    title: string,
    closed: boolean,
): Promise<void> {
    await client.sendMessage(roomId, null, topicEditContent(topic.rootEventId, title, closed) as never);
}

export async function sendTopicsState(client: MatrixClient, roomId: string, state: PsstTopicsState): Promise<void> {
    await client.sendStateEvent(roomId, PSST_TOPICS_EVENT_TYPE as never, topicsStateContent(state) as never, "");
}

/** Close / reopen: the author edits the root (unless an admin closed it), an admin writes the state. */
export async function setTopicClosed(
    client: MatrixClient,
    room: Room,
    topic: PsstTopic,
    closed: boolean,
): Promise<void> {
    if (topic.senderId === client.getSafeUserId() && !topic.closedByAdmin) {
        await editTopic(client, room.roomId, topic, topic.title, closed);
    } else if (canManageTopics(room, client)) {
        await sendTopicsState(
            client,
            room.roomId,
            settingTopicClosed(topicsStateOfRoom(room), closed, topic.rootEventId),
        );
    } else {
        throw new Error("Not allowed to change this topic");
    }
}
