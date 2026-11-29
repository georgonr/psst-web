/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// Wire format checks copied from psst iOS Components/PsstRooms/Tests/PsstRoomsTests/TopicTests.swift

import { describe, it, expect } from "vitest";

import {
    canRenameTopic,
    canToggleTopicClosed,
    compareTopics,
    normalizedTopicTitle,
    parseTopic,
    parseTopicsState,
    PSST_TOPIC_MAX_TITLE_LENGTH,
    type PsstTopic,
    settingTopicClosed,
    topicEditContent,
    topicRootContent,
    topicsStateContent,
} from "./topics";
import { stableJson } from "../test/stableJson";

describe("topic codecs", () => {
    it("gives the root a readable body", () => {
        const content = topicRootContent("  Výlet\ndo Tatier ");
        expect(content["msgtype"]).toBe("m.text");
        expect(content["body"]).toBe("📌 Výlet do Tatier");
        expect(stableJson(content)).toBe(
            '{"body":"📌 Výlet do Tatier","eu.macet.psst.topic":{"closed":false,"title":"Výlet do Tatier"},"msgtype":"m.text"}',
        );
        expect(parseTopic(content)).toEqual({ title: "Výlet do Tatier", closed: false });
    });

    it("renames and closes through an edit", () => {
        const root = topicRootContent("Starý");
        const edit = topicEditContent("$r", "Nový", true);
        expect(edit["body"]).toBe("* 🔒 Nový");
        expect(edit["m.relates_to"]).toEqual({ rel_type: "m.replace", event_id: "$r" });
        expect((edit["m.new_content"] as Record<string, unknown>)["body"]).toBe("🔒 Nový");
        expect(parseTopic(root, edit)).toEqual({ title: "Nový", closed: true });
        // an edit of a non-topic message doesn't make it a topic
        expect(parseTopic({ msgtype: "m.text", body: "hi" }, edit)).toBeNull();
        // a broken edit keeps the original
        expect(parseTopic(root, { "m.new_content": { body: "x" } })).toEqual({ title: "Starý", closed: false });
        // empty titles are not topics
        expect(parseTopic({ "eu.macet.psst.topic": { title: "  " } })).toBeNull();
        expect(parseTopic({ "eu.macet.psst.topic": "x" })).toBeNull();
        expect([...normalizedTopicTitle("a".repeat(200))].length).toBe(PSST_TOPIC_MAX_TITLE_LENGTH);
    });

    it("round-trips the topics state", () => {
        let state = settingTopicClosed({ enabled: true, closed: [] }, true, "$a");
        state = settingTopicClosed(state, true, "$b");
        expect(stableJson(topicsStateContent(state))).toBe('{"closed":["$a","$b"],"enabled":true}');
        expect(parseTopicsState(topicsStateContent(state))).toEqual(state);
        expect(settingTopicClosed(state, false, "$a").closed).toEqual(["$b"]);
        expect(parseTopicsState({})).toEqual({ enabled: false, closed: [] });
        expect(parseTopicsState({ enabled: 1, closed: ["$x", 3, "nope"] })).toEqual({ enabled: true, closed: ["$x"] });
        expect(stableJson(topicsStateContent({ enabled: false, closed: [] }))).toBe('{"enabled":false}');
        expect(parseTopicsState("garbage")).toEqual({ enabled: false, closed: [] });
    });

    const topic = (id: string, extra: Partial<PsstTopic> = {}): PsstTopic => ({
        rootEventId: id,
        title: id,
        closedByAuthor: false,
        closedByAdmin: false,
        senderId: "@a",
        createdAt: 1000,
        replyCount: 0,
        lastActivity: 1000,
        ...extra,
    });

    it("orders tabs: open first, most recently active first", () => {
        const sorted = [
            topic("$old", { lastActivity: 900 }),
            topic("$admin", { closedByAdmin: true, lastActivity: 1400 }),
            topic("$r", { lastActivity: 1050 }),
            topic("$closed", { closedByAuthor: true, lastActivity: 1500 }),
        ].sort(compareTopics);
        expect(sorted.map((t) => t.rootEventId)).toEqual(["$r", "$old", "$closed", "$admin"]);
    });

    it("knows who may rename and close", () => {
        const own = topic("$t", { senderId: "@me" });
        expect(canRenameTopic(own, "@me")).toBe(true);
        expect(canRenameTopic(own, "@other")).toBe(false);
        expect(canToggleTopicClosed(own, "@me", false)).toBe(true);
        expect(canToggleTopicClosed(own, "@other", true)).toBe(true);
        expect(canToggleTopicClosed(own, "@other", false)).toBe(false);
        // an admin-closed topic can only be reopened by an admin
        expect(canToggleTopicClosed({ ...own, closedByAdmin: true }, "@me", false)).toBe(false);
    });
});
