/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";
import { containsLink, fold, foldedIncludes, matchesAllPrefixes, snippet, tokens } from "./fold";

describe("PSST (R-2612) fold", () => {
    it("is case and diacritics insensitive like iOS TextNormalizer", () => {
        expect(fold("Čakám na Ľuboša")).toBe("cakam na lubosa");
        expect(fold("čierna")).toBe(fold("cierna"));
        expect(fold("ČIERNA")).toBe("cierna");
        expect(fold("Ťažký ďateľ, ŕba, ôsmy, äno, ĺ")).toBe("tazky datel, rba, osmy, ano, l");
        expect(fold("Łódź straße")).toBe("lodz strasse");
    });

    it("tokens split on punctuation", () => {
        expect(tokens("  Čakám, na-Ľuboša!! ")).toEqual(["cakam", "na", "lubosa"]);
        expect(tokens("   ")).toEqual([]);
    });

    it("prefix matching of every word", () => {
        expect(matchesAllPrefixes("Čierna mačka skáče", "cier mac")).toBe(true);
        expect(matchesAllPrefixes("Čierna mačka skáče", "čierna")).toBe(true);
        expect(matchesAllPrefixes("cierna", "Čierna")).toBe(true);
        expect(matchesAllPrefixes("Čierna mačka", "ierna")).toBe(false);
        expect(matchesAllPrefixes("Čierna mačka", "")).toBe(false);
        expect(foldedIncludes("Janko Hraško", "JANK")).toBe(true);
        expect(foldedIncludes("Ján Novák", "novak")).toBe(true);
        expect(foldedIncludes("Ján", " ")).toBe(false);
    });

    it("links", () => {
        expect(containsLink("pozri https://psst.pro/x")).toBe(true);
        expect(containsLink("www.example.com")).toBe(true);
        expect(containsLink("bez odkazu")).toBe(false);
    });

    it("snippet highlights the folded matches in the original text", () => {
        const s = snippet("Dnes je čierna mačka na streche", "cierna mac");
        expect(s.highlights.map(([a, b]) => s.text.slice(a, b))).toEqual(["čierna", "mač"]);
        const long = snippet("a ".repeat(100) + "Ľuboš príde", "lubos", 30);
        expect(long.text.startsWith("…")).toBe(true);
        expect(long.highlights.map(([a, b]) => long.text.slice(a, b))).toEqual(["Ľuboš"]);
    });
});
