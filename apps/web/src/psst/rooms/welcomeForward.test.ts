/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// PSST (R-2701): welcome message (B1) and forward with source (B3) — JSON examples of the shared spec R-2701 v1.

import { describe, it, expect } from "vitest";

import {
    parseWelcomeEvent,
    parseWelcomeState,
    PSST_WELCOME_REPOST_INTERVAL_MS,
    repostDelayMs,
    shouldRepostWelcome,
    validateWelcomeText,
    welcomeEventContent,
    welcomeForMember,
    welcomeStateContent,
} from "./welcome";
import {
    channelNameFromFooter,
    forwardedFromContent,
    parseForwardedFrom,
    PSST_FORWARDED_FROM_KEY,
    withForwardSource,
} from "./forwardedFrom";
import { stableJson } from "../test/stableJson";

describe("welcome codec", () => {
    it("encodes the spec examples", () => {
        expect(stableJson(welcomeEventContent("Ahoj!"))).toBe('{"body":"Ahoj!","version":1}');
        expect(stableJson(welcomeEventContent("Ahoj!", "$orig"))).toBe(
            '{"body":"Ahoj!","repost_of":"$orig","version":1}',
        );
        expect(stableJson(welcomeStateContent(true, "$orig"))).toBe('{"enabled":true,"event_id":"$orig","version":1}');
        expect(stableJson(welcomeStateContent(false))).toBe('{"enabled":false,"version":1}');
        expect(stableJson(welcomeStateContent(false, "$orig"))).toBe('{"enabled":false,"version":1}');
    });

    it("parses events and state", () => {
        expect(parseWelcomeEvent({ body: "Ahoj", repost_of: "$o", version: 1 })).toEqual({
            body: "Ahoj",
            repostOf: "$o",
            version: 1,
        });
        expect(parseWelcomeEvent({ body: "", version: 1 })).toBeNull();
        expect(parseWelcomeEvent({ body: "x" })).toBeNull();
        expect(parseWelcomeState({ enabled: true, event_id: "$o", version: 1 })).toEqual({
            enabled: true,
            eventId: "$o",
            version: 1,
        });
        expect(parseWelcomeState({ enabled: true, version: 1 }).enabled).toBe(false);
        expect(parseWelcomeState(undefined).enabled).toBe(false);
        expect(parseWelcomeState({ enabled: false, event_id: "$o", version: 1 })).toEqual({
            enabled: false,
            eventId: undefined,
            version: 1,
        });
    });

    it("limits the text to 1000 characters", () => {
        expect(validateWelcomeText("  ")).toEqual({ ok: false, error: "empty" });
        expect(validateWelcomeText(" Vitajte ")).toEqual({ ok: true, text: "Vitajte" });
        expect(validateWelcomeText("👍".repeat(1000)).ok).toBe(true);
        expect(validateWelcomeText("a".repeat(1001))).toEqual({ ok: false, error: "too_long" });
    });
});

describe("welcome re-posts", () => {
    const base = {
        enabled: true,
        myUserId: "@admin:psst.pro",
        myPowerLevel: 100,
        joinUserId: "@new:psst.pro",
        joinTs: 2000,
        latestWelcomeTs: 1000,
        lastRepostAt: undefined,
        now: 10_000_000,
    };

    it("re-posts for a join newer than the latest welcome", () => {
        expect(shouldRepostWelcome(base)).toBe(true);
        expect(shouldRepostWelcome({ ...base, latestWelcomeTs: undefined })).toBe(true);
    });

    it("does not re-post when off, for own joins, for members, or when already re-posted", () => {
        expect(shouldRepostWelcome({ ...base, enabled: false })).toBe(false);
        expect(shouldRepostWelcome({ ...base, joinUserId: base.myUserId })).toBe(false);
        expect(shouldRepostWelcome({ ...base, myPowerLevel: 49 })).toBe(false);
        expect(shouldRepostWelcome({ ...base, myPowerLevel: 50 })).toBe(true);
        expect(shouldRepostWelcome({ ...base, latestWelcomeTs: 2000 })).toBe(false);
        expect(shouldRepostWelcome({ ...base, latestWelcomeTs: 3000 })).toBe(false);
    });

    it("re-posts at most once per 10 minutes per room", () => {
        expect(shouldRepostWelcome({ ...base, lastRepostAt: base.now - 60_000 })).toBe(false);
        expect(shouldRepostWelcome({ ...base, lastRepostAt: base.now - PSST_WELCOME_REPOST_INTERVAL_MS })).toBe(true);
    });

    it("waits 5–60 s", () => {
        expect(repostDelayMs(0)).toBe(5000);
        expect(repostDelayMs(0.5)).toBe(32_500);
        expect(repostDelayMs(0.999999)).toBeLessThanOrEqual(60_000);
        expect(repostDelayMs(7)).toBe(60_000);
    });

    it("shows the newest welcome sent at or after the member's join", () => {
        const candidates = [
            { eventId: "$1", ts: 100, body: "old" },
            { eventId: "$2", ts: 500, body: "repost" },
            { eventId: "$3", ts: 700, body: "newer" },
        ];
        expect(welcomeForMember(candidates, 500)?.eventId).toBe("$3");
        expect(welcomeForMember(candidates, 800)).toBeNull();
        expect(welcomeForMember(candidates, undefined)).toBeNull();
    });

    it("gives no card to members who were already in the room when the welcome was set", () => {
        const candidates = [
            { eventId: "$orig", ts: 300, body: "original" },
            { eventId: "$repost", ts: 900, body: "repost for a later join" },
        ];
        // joined at 100, welcome set at 300: an existing member — neither the original nor the later re-post
        expect(welcomeForMember(candidates, 100, 300)).toBeNull();
        expect(welcomeForMember(candidates, 300, 300)).toBeNull();
        // joined at 800, after the welcome was set: a new member gets the re-post
        expect(welcomeForMember(candidates, 800, 300)?.eventId).toBe("$repost");
    });
});

describe("forward with source", () => {
    const source = { eventId: "$p", roomId: "!c:psst.pro", via: ["psst.pro"] };

    it("encodes the spec example", () => {
        expect(stableJson(forwardedFromContent(source))).toBe(
            '{"event_id":"$p","room_id":"!c:psst.pro","version":1,"via":["psst.pro"]}',
        );
    });

    it("adds the source and the footer to text", () => {
        const content = withForwardSource({ msgtype: "m.text", body: "Novinka" }, source, "Správy");
        expect(content["body"]).toBe("Novinka\n\n— Správy: https://psst.pro/r/!c:psst.pro/$p?via=psst.pro");
        expect(content[PSST_FORWARDED_FROM_KEY]).toEqual(forwardedFromContent(source));
        expect(parseForwardedFrom(content)).toEqual({ ...source, version: 1 });
        expect(channelNameFromFooter(content["body"], source)).toBe("Správy");
        const notice = withForwardSource({ msgtype: "m.notice", body: "N" }, source, "K");
        expect(notice["body"]).toBe("N\n\n— K: https://psst.pro/r/!c:psst.pro/$p?via=psst.pro");
    });

    it("keeps media bodies", () => {
        const content = withForwardSource({ msgtype: "m.image", body: "foto.jpg", url: "mxc://x/y" }, source, "K");
        expect(content["body"]).toBe("foto.jpg");
        expect(content["url"]).toBe("mxc://x/y");
        expect(parseForwardedFrom(content)?.eventId).toBe("$p");
        expect(channelNameFromFooter("foto.jpg", source)).toBeUndefined();
    });

    it("rejects broken sources", () => {
        expect(parseForwardedFrom({ [PSST_FORWARDED_FROM_KEY]: { event_id: "$p", room_id: "!c" } })).toBeNull();
        expect(parseForwardedFrom({ [PSST_FORWARDED_FROM_KEY]: "x" })).toBeNull();
        expect(parseForwardedFrom({})).toBeNull();
    });
});
