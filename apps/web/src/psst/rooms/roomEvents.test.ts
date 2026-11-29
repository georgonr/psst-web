/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, beforeEach, vi } from "vitest";
import { EventType, MatrixEvent, PendingEventOrdering, Room } from "matrix-js-sdk/src/matrix";

import { stubClient } from "test-utils";
import {
    anchorsInDiscussion,
    channelStateOfRoom,
    createChannel,
    discussionStateOfRoom,
    ensureAnchor,
    isPsstChannelPost,
    postSummary,
} from "./channelEvents";
import { collectTopics, setTopicClosed, topicOfEvent, topicsStateOfRoom } from "./topicEvents";
import { anchorContent, PSST_CHANNEL_DISCUSSION_EVENT_TYPE, PSST_CHANNEL_EVENT_TYPE } from "./channels";
import { PSST_TOPICS_EVENT_TYPE, topicEditContent, topicRootContent } from "./topics";

const ME = "@me:psst.pro";
let counter = 0;

function message(roomId: string, content: object, extra: Partial<{ sender: string; ts: number; id: string }> = {}) {
    return new MatrixEvent({
        type: EventType.RoomMessage,
        room_id: roomId,
        sender: extra.sender ?? ME,
        origin_server_ts: extra.ts ?? 1000 + counter,
        event_id: extra.id ?? `$e${++counter}`,
        content,
    });
}

function state(roomId: string, type: string, content: object): MatrixEvent {
    return new MatrixEvent({
        type,
        state_key: "",
        room_id: roomId,
        sender: ME,
        content,
        event_id: `$s${++counter}`,
    });
}

describe("channels on js-sdk rooms", () => {
    let client: ReturnType<typeof stubClient>;
    let channel: Room;
    let discussion: Room;

    beforeEach(() => {
        client = stubClient();
        client.getUserId = vi.fn().mockReturnValue(ME);
        client.getSafeUserId = vi.fn().mockReturnValue(ME);
        channel = new Room("!c:psst.pro", client, ME, { pendingEventOrdering: PendingEventOrdering.Detached });
        discussion = new Room("!d:psst.pro", client, ME, { pendingEventOrdering: PendingEventOrdering.Detached });
        channel.currentState.setStateEvents([
            state("!c:psst.pro", PSST_CHANNEL_EVENT_TYPE, {
                version: 1,
                discussion_room: "!d:psst.pro",
                via: ["psst.pro"],
            }),
        ]);
        discussion.currentState.setStateEvents([
            state("!d:psst.pro", PSST_CHANNEL_DISCUSSION_EVENT_TYPE, { version: 1, channel_room: "!c:psst.pro" }),
        ]);
        const rooms: Record<string, Room> = { "!c:psst.pro": channel, "!d:psst.pro": discussion };
        client.getRoom = vi.fn((id: string) => rooms[id] ?? null) as never;
        vi.spyOn(discussion, "getMyMembership").mockReturnValue("join");
    });

    it("reads the linking state", () => {
        expect(channelStateOfRoom(channel)?.discussionRoomId).toBe("!d:psst.pro");
        expect(discussionStateOfRoom(discussion)?.channelRoomId).toBe("!c:psst.pro");
        expect(channelStateOfRoom(discussion)).toBeNull();
        const post = message("!c:psst.pro", { msgtype: "m.text", body: "Oznam" }, { id: "$p" });
        expect(isPsstChannelPost(post)).toBe(true);
        expect(isPsstChannelPost(message("!d:psst.pro", { msgtype: "m.text", body: "comment" }))).toBe(false);
        expect(
            isPsstChannelPost(
                message("!c:psst.pro", {
                    "msgtype": "m.text",
                    "body": "* edit",
                    "m.relates_to": { rel_type: "m.replace", event_id: "$p" },
                }),
            ),
        ).toBe(false);
    });

    it("finds the earliest anchor of a post in the discussion timeline", async () => {
        const fmt = (ex: string, link: string): string => `💬 ${ex}\n${link}`;
        const late = message("!d:psst.pro", anchorContent({ eventId: "$p", body: "x" }, "!c:psst.pro", [], fmt), {
            id: "$late",
            ts: 2000,
        });
        const early = message("!d:psst.pro", anchorContent({ eventId: "$p", body: "x" }, "!c:psst.pro", [], fmt), {
            id: "$early",
            ts: 1500,
        });
        const plain = message("!d:psst.pro", { msgtype: "m.text", body: "hi" });
        await discussion.addLiveEvents([late, early, plain], { addToState: false });
        expect(
            anchorsInDiscussion(discussion)
                .map((a) => a.eventId)
                .sort(),
        ).toEqual(["$early", "$late"]);
        expect(postSummary(discussion, "!c:psst.pro", "$p").anchorEventId).toBe("$early");
        expect(postSummary(discussion, "!c:psst.pro", "$other")).toEqual({ commentCount: 0, reactions: [] });
        expect(postSummary(null, "!c:psst.pro", "$p")).toEqual({ commentCount: 0, reactions: [] });
    });

    it("creates the anchor on the first comment and reuses it afterwards", async () => {
        const post = message("!c:psst.pro", { msgtype: "m.text", body: "Zajtra nepôjde voda" }, { id: "$p" });
        client.sendMessage = vi.fn().mockResolvedValue({ event_id: "$anchor" });
        const result = await ensureAnchor(client, channel, post);
        expect(result).toEqual({ discussion, anchorEventId: "$anchor" });
        const [roomId, threadId, content] = (client.sendMessage as ReturnType<typeof vi.fn>).mock.calls[0];
        expect(roomId).toBe("!d:psst.pro");
        expect(threadId).toBeNull();
        expect(content["eu.macet.psst.channel_post"]).toEqual({ room_id: "!c:psst.pro", event_id: "$p" });
        expect(content["body"]).toContain("Zajtra nepôjde voda");
        expect(content["body"]).toContain("https://psst.pro/r/!c:psst.pro/$p?via=psst.pro");

        await discussion.addLiveEvents([message("!d:psst.pro", content, { id: "$anchor" })], { addToState: false });
        client.sendMessage = vi.fn();
        expect(await ensureAnchor(client, channel, post)).toEqual({ discussion, anchorEventId: "$anchor" });
        expect(client.sendMessage).not.toHaveBeenCalled();
    });

    it("creates two linked encrypted rooms", async () => {
        const ids = ["!chan:psst.pro", "!disc:psst.pro"];
        client.createRoom = vi.fn(async () => ({ room_id: ids.shift()! }));
        const result = await createChannel(client, {
            name: "Novinky",
            topic: "",
            access: "public_link",
            aliasLocalPart: "novinky",
            creatorUserId: ME,
        });
        expect(result).toEqual({
            ok: true,
            channelRoomId: "!chan:psst.pro",
            discussionRoomId: "!disc:psst.pro",
            link: "https://psst.pro/r/%23novinky:psst.pro",
        });
        const calls = (client.createRoom as ReturnType<typeof vi.fn>).mock.calls;
        expect(calls).toHaveLength(2);
        for (const [options] of calls) {
            expect(options.initial_state.some((e: { type: string }) => e.type === "m.room.encryption")).toBe(true);
        }
        expect(calls[1][0].initial_state).toContainEqual({
            type: "m.room.join_rules",
            state_key: "",
            content: { join_rule: "restricted", allow: [{ type: "m.room_membership", room_id: "!chan:psst.pro" }] },
        });
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            "!chan:psst.pro",
            PSST_CHANNEL_EVENT_TYPE,
            { version: 1, discussion_room: "!disc:psst.pro", via: ["psst.pro"] },
            "",
        );
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            "!disc:psst.pro",
            PSST_CHANNEL_DISCUSSION_EVENT_TYPE,
            { version: 1, channel_room: "!chan:psst.pro", via: ["psst.pro"] },
            "",
        );
    });

    it("reports creation failures", async () => {
        expect(
            await createChannel(client, {
                name: "",
                topic: "",
                access: "invite_only",
                aliasLocalPart: "",
                creatorUserId: ME,
            }),
        ).toEqual({ ok: false, error: "invalid" });
        client.createRoom = vi.fn().mockRejectedValue(new Error("M_ROOM_IN_USE"));
        expect(
            await createChannel(client, {
                name: "X",
                topic: "",
                access: "public_link",
                aliasLocalPart: "x",
                creatorUserId: ME,
            }),
        ).toEqual({ ok: false, error: "channel_room_failed" });
    });
});

describe("topics on js-sdk rooms", () => {
    let client: ReturnType<typeof stubClient>;
    let room: Room;

    beforeEach(() => {
        client = stubClient();
        client.getSafeUserId = vi.fn().mockReturnValue(ME);
        room = new Room("!g:psst.pro", client, ME, { pendingEventOrdering: PendingEventOrdering.Detached });
    });

    it("collects topic roots from the timeline, with admin-closed ones from the state", async () => {
        const a = message("!g:psst.pro", topicRootContent("Fotky"), { id: "$a", ts: 1000 });
        const b = message("!g:psst.pro", topicRootContent("Výlet"), { id: "$b", ts: 2000, sender: "@x:psst.pro" });
        const plain = message("!g:psst.pro", { msgtype: "m.text", body: "📌 not a topic" });
        await room.addLiveEvents([a, b, plain], { addToState: false });
        room.currentState.setStateEvents([
            state("!g:psst.pro", PSST_TOPICS_EVENT_TYPE, { enabled: true, closed: ["$a"] }),
        ]);
        expect(topicsStateOfRoom(room)).toEqual({ enabled: true, closed: ["$a"] });
        const topics = collectTopics(room);
        expect(topics.map((t) => [t.rootEventId, t.title, t.closedByAdmin])).toEqual([
            ["$b", "Výlet", false],
            ["$a", "Fotky", true],
        ]);
        expect(topicOfEvent(plain)).toBeNull();
    });

    it("applies the author's edit", async () => {
        const root = message("!g:psst.pro", topicRootContent("Starý"), { id: "$r" });
        const edit = message("!g:psst.pro", topicEditContent("$r", "Nový", true), { id: "$edit" });
        root.makeReplaced(edit);
        expect(topicOfEvent(root)).toEqual({ title: "Nový", closed: true });
    });

    it("closes own topics by an edit and others' by the state (admins)", async () => {
        const topic = {
            rootEventId: "$t",
            title: "T",
            closedByAuthor: false,
            closedByAdmin: false,
            senderId: ME,
            createdAt: 0,
            replyCount: 0,
            lastActivity: 0,
        };
        await setTopicClosed(client, room, topic, true);
        expect(client.sendMessage).toHaveBeenCalledWith("!g:psst.pro", null, topicEditContent("$t", "T", true));

        vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(true);
        await setTopicClosed(client, room, { ...topic, senderId: "@other:psst.pro" }, true);
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            "!g:psst.pro",
            PSST_TOPICS_EVENT_TYPE,
            { enabled: false, closed: ["$t"] },
            "",
        );

        vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(false);
        await expect(setTopicClosed(client, room, { ...topic, senderId: "@other:psst.pro" }, true)).rejects.toThrow();
    });
});
