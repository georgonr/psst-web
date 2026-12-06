/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";

import PsstPermalinkConstructor, {
    encodePsstSegment,
    isPsstPermalink,
    isPsstPermalinkPrefix,
} from "./PsstPermalinkConstructor";
import { PermalinkParts } from "./PermalinkConstructor";

describe("PsstPermalinkConstructor (D111)", () => {
    const psst = new PsstPermalinkConstructor();

    describe("builders output exactly the psst format", () => {
        it("user", () => {
            expect(psst.forUser("@alice:psst.pro")).toBe("https://psst.pro/u/@alice:psst.pro");
        });

        it("room by alias (# encoded as %23, no via)", () => {
            expect(psst.forRoom("#general:psst.pro")).toBe("https://psst.pro/r/%23general:psst.pro");
            expect(psst.forRoom("#general:psst.pro", ["psst.pro"])).toBe("https://psst.pro/r/%23general:psst.pro");
        });

        it("room by id with via", () => {
            expect(psst.forRoom("!AbCd:psst.pro", ["psst.pro"])).toBe("https://psst.pro/r/!AbCd:psst.pro?via=psst.pro");
            expect(psst.forRoom("!AbCd:psst.pro", ["a.org", "b.org"])).toBe(
                "https://psst.pro/r/!AbCd:psst.pro?via=a.org&via=b.org",
            );
            expect(psst.forRoom("!AbCd:psst.pro")).toBe("https://psst.pro/r/!AbCd:psst.pro");
        });

        it("event in a room", () => {
            expect(psst.forEvent("!AbCd:psst.pro", "$evtId", ["psst.pro"])).toBe(
                "https://psst.pro/r/!AbCd:psst.pro/$evtId?via=psst.pro",
            );
            expect(psst.forEvent("#general:psst.pro", "$evtId", ["psst.pro"])).toBe(
                "https://psst.pro/r/%23general:psst.pro/$evtId",
            );
        });

        it("forEntity", () => {
            expect(psst.forEntity("@alice:psst.pro")).toBe("https://psst.pro/u/@alice:psst.pro");
            expect(psst.forEntity("#general:psst.pro")).toBe("https://psst.pro/r/%23general:psst.pro");
            expect(psst.forEntity("!AbCd:psst.pro")).toBe("https://psst.pro/r/!AbCd:psst.pro");
            expect(() => psst.forEntity("nope")).toThrow();
        });

        it("encodes each identifier as one segment, keeping @ ! $ : literal", () => {
            expect(encodePsstSegment("@a/b:psst.pro")).toBe("@a%2Fb:psst.pro");
            expect(encodePsstSegment("$ev/ent+id")).toBe("$ev%2Fent%2Bid");
            expect(encodePsstSegment("#a b:psst.pro")).toBe("%23a%20b:psst.pro");
            expect(encodePsstSegment("!x:psst.pro:8448")).toBe("!x:psst.pro:8448");
        });

        it("uses the configured base without a trailing slash", () => {
            expect(new PsstPermalinkConstructor("https://www.psst.pro/").forUser("@a:psst.pro")).toBe(
                "https://www.psst.pro/u/@a:psst.pro",
            );
        });
    });

    describe("parsePermalink", () => {
        it.each([
            ["https://psst.pro/u/@alice:psst.pro", PermalinkParts.forUser("@alice:psst.pro")],
            ["https://www.psst.pro/u/@alice:psst.pro", PermalinkParts.forUser("@alice:psst.pro")],
            ["http://psst.pro/u/@alice:psst.pro", PermalinkParts.forUser("@alice:psst.pro")],
            ["psst.pro/u/@alice:psst.pro", PermalinkParts.forUser("@alice:psst.pro")],
            ["https://psst.pro/u/%40alice%3Apsst.pro", PermalinkParts.forUser("@alice:psst.pro")],
            ["https://psst.pro/u/@alice:psst.pro/", PermalinkParts.forUser("@alice:psst.pro")],
            ["https://psst.pro/r/%23general:psst.pro", PermalinkParts.forRoom("#general:psst.pro", [])],
            ["https://psst.pro/r/#general:psst.pro", PermalinkParts.forRoom("#general:psst.pro", [])],
            ["https://www.psst.pro/r/#general:psst.pro", PermalinkParts.forRoom("#general:psst.pro", [])],
            ["https://psst.pro/r/!AbCd:psst.pro?via=psst.pro", PermalinkParts.forRoom("!AbCd:psst.pro", ["psst.pro"])],
            [
                "https://psst.pro/r/!AbCd:psst.pro?via=a.org&via=b.org",
                PermalinkParts.forRoom("!AbCd:psst.pro", ["a.org", "b.org"]),
            ],
            [
                "https://psst.pro/r/!AbCd:psst.pro/$evtId?via=psst.pro",
                PermalinkParts.forEvent("!AbCd:psst.pro", "$evtId", ["psst.pro"]),
            ],
            [
                "https://psst.pro/r/%23general:psst.pro/$evtId",
                PermalinkParts.forEvent("#general:psst.pro", "$evtId", []),
            ],
            ["https://psst.pro/r/#general:psst.pro/$evt", PermalinkParts.forEvent("#general:psst.pro", "$evt", [])],
            ["https://psst.pro/r/!r:psst.pro/$ev%2Fslash", PermalinkParts.forEvent("!r:psst.pro", "$ev/slash", [])],
            ["https://psst.pro/r/!r:psst.pro/$ev/slash", PermalinkParts.forEvent("!r:psst.pro", "$ev/slash", [])],
        ])("parses %s", (url, expected) => {
            expect(psst.parsePermalink(url)).toEqual(expected);
        });

        it.each([
            "",
            "hello",
            "https://psst.pro/",
            "https://psst.pro/privacy",
            "https://psst.pro/u/",
            "https://psst.pro/u/alice",
            "https://psst.pro/r/general",
            "https://psst.pro/r/!r:psst.pro/notanevent",
            "https://evil.example/u/@alice:psst.pro",
            "https://psst.pro.evil.example/u/@alice:psst.pro",
            "https://app.psst.pro/u/@alice:psst.pro",
        ])("rejects %s", (url) => {
            expect(() => psst.parsePermalink(url)).toThrow();
        });

        it("round-trips every builder", () => {
            const cases: [string, PermalinkParts][] = [
                [psst.forUser("@a/b:psst.pro"), PermalinkParts.forUser("@a/b:psst.pro")],
                [psst.forRoom("#gen eral:psst.pro"), PermalinkParts.forRoom("#gen eral:psst.pro", [])],
                [psst.forRoom("!AbCd:psst.pro", ["psst.pro"]), PermalinkParts.forRoom("!AbCd:psst.pro", ["psst.pro"])],
                [
                    psst.forEvent("!AbCd:psst.pro", "$ab/c+d", ["psst.pro", "x.org"]),
                    PermalinkParts.forEvent("!AbCd:psst.pro", "$ab/c+d", ["psst.pro", "x.org"]),
                ],
                [psst.forEvent("#g:psst.pro", "$e", []), PermalinkParts.forEvent("#g:psst.pro", "$e", [])],
            ];
            for (const [url, parts] of cases) {
                expect(url.startsWith("https://psst.pro/")).toBe(true);
                expect(psst.parsePermalink(url)).toEqual(parts);
            }
        });
    });

    it("isPermalinkHost", () => {
        expect(psst.isPermalinkHost("psst.pro")).toBe(true);
        expect(psst.isPermalinkHost("www.psst.pro")).toBe(true);
        expect(psst.isPermalinkHost("app.psst.pro")).toBe(false);
        expect(psst.isPermalinkHost("example.org")).toBe(false);
    });

    it("isPsstPermalink", () => {
        expect(isPsstPermalink("https://psst.pro/u/@a:psst.pro")).toBe(true);
        expect(isPsstPermalink("https://psst.pro/r/#a:psst.pro")).toBe(true);
        expect(isPsstPermalink("https://psst.pro/terms")).toBe(false);
        expect(isPsstPermalink("https://app.psst.pro/#/room/#a:psst.pro")).toBe(false);
    });

    it("isPsstPermalinkPrefix", () => {
        expect(isPsstPermalinkPrefix("https://psst.pro")).toBe(true);
        expect(isPsstPermalinkPrefix("https://psst.pro/")).toBe(true);
        expect(isPsstPermalinkPrefix("https://www.psst.pro")).toBe(true);
        expect(isPsstPermalinkPrefix("https://app.psst.pro")).toBe(false);
        expect(isPsstPermalinkPrefix("https://psst.pro/app")).toBe(false);
        expect(isPsstPermalinkPrefix("https://element.fs.tld")).toBe(false);
        expect(isPsstPermalinkPrefix(undefined)).toBe(false);
        expect(isPsstPermalinkPrefix("not a url")).toBe(false);
    });
    // PSST (R-2701): community links
    it("builds and parses /c/ community links", () => {
        const c = new PsstPermalinkConstructor();
        expect(c.forCommunity("!Space:psst.pro", ["psst.pro"])).toBe("https://psst.pro/c/!Space:psst.pro?via=psst.pro");
        expect(c.forCommunity("#klub:psst.pro", ["psst.pro"])).toBe("https://psst.pro/c/%23klub:psst.pro?via=psst.pro");
        expect(c.parsePermalink("https://psst.pro/c/!Space:psst.pro?via=psst.pro")).toEqual(
            PermalinkParts.forRoom("!Space:psst.pro", ["psst.pro"]),
        );
        expect(c.parsePermalink("https://www.psst.pro/c/%23klub:psst.pro").roomIdOrAlias).toBe("#klub:psst.pro");
        expect(c.parsePermalink("https://psst.pro/c/#klub:psst.pro").roomIdOrAlias).toBe("#klub:psst.pro");
        expect(c.parsePermalink("psst.pro/c/!S:psst.pro").roomIdOrAlias).toBe("!S:psst.pro");
        expect(() => c.parsePermalink("https://psst.pro/c/!S:psst.pro/$e")).toThrow();
        expect(() => c.parsePermalink("https://psst.pro/c/@a:psst.pro")).toThrow();
        expect(isPsstPermalink("https://psst.pro/c/!S:psst.pro")).toBe(true);
    });
});
