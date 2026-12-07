/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";

import en from "../../i18n/strings/en_EN.json";
import sk from "../../i18n/strings/sk.json";
import { docsLanguage, docsUrl, PSST_HELP_TOPICS, topicKey } from "./helpTopics";

describe("help links (R-2701-UX, C/H)", () => {
    it("uses sk for a Slovak UI, else en", () => {
        expect(docsLanguage("sk")).toBe("sk");
        expect(docsLanguage("sk-SK")).toBe("sk");
        expect(docsLanguage("sk_SK")).toBe("sk");
        expect(docsLanguage("en")).toBe("en");
        expect(docsLanguage("en-US")).toBe("en");
        expect(docsLanguage("cs")).toBe("en");
        expect(docsLanguage("skx")).toBe("en");
        expect(docsLanguage(undefined)).toBe("en");
    });

    it("builds the index and topic URLs", () => {
        expect(docsUrl("sk")).toBe("https://psst.pro/docs/sk/");
        expect(docsUrl("en")).toBe("https://psst.pro/docs/en/");
        expect(docsUrl("sk", "walkie-talkie")).toBe("https://psst.pro/docs/sk/walkie-talkie");
        expect(docsUrl("de", "first-steps")).toBe("https://psst.pro/docs/en/first-steps");
    });

    it("has the 20 topics of the spec, in order, each titled in SK and EN", () => {
        expect(PSST_HELP_TOPICS).toEqual([
            "first-steps",
            "account",
            "verification",
            "chats",
            "groups",
            "channels",
            "communities",
            "threads",
            "walkie-talkie",
            "calls",
            "round-video",
            "screen-protection",
            "welcome",
            "lora",
            "notifications",
            "desktop-web",
            "install",
            "privacy",
            "faq",
            "changelog",
        ]);
        const enHelp = (en as unknown as Record<string, Record<string, string>>)["psst_help"];
        const skHelp = (sk as unknown as Record<string, Record<string, string>>)["psst_help"];
        for (const slug of PSST_HELP_TOPICS) {
            expect(enHelp[topicKey(slug)]).toBeTruthy();
            expect(skHelp[topicKey(slug)]).toBeTruthy();
        }
        expect(skHelp["topic_screen_protection"]).toBe("Ochrana obrazovky a zákaz preposielania");
        expect(enHelp["topic_verification"]).toBe("Device verification and key backup");
    });
});
