/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";
import { GifParseError, gifAttribution, gifFileName, parseSearch, proxied, searchUrl } from "./commonsGif";
import { CommonsGifProvider, GifProviderError } from "./gifProvider";

/** The iOS fixture (GifTests.swift): formatversion 1, one URL the proxy missed, a foreign host, a PNG, a huge file. */
const commonsFixture = String.raw`
{"batchcomplete":"","continue":{"gsroffset":20,"continue":"gsroffset||"},"query":{"pages":{
 "200":{"pageid":200,"ns":6,"title":"File:Dancing cat.gif","index":2,"imagerepository":"local","imageinfo":[{"url":"https://app.psst.pro/gif/media/wikipedia/commons/a/ab/Dancing_cat.gif","descriptionurl":"https://commons.wikimedia.org/wiki/File:Dancing_cat.gif","size":345678,"width":480,"height":360,"mime":"image/gif","thumburl":"https://app.psst.pro/gif/media/wikipedia/commons/thumb/a/ab/Dancing_cat.gif/220px-Dancing_cat.gif","thumbwidth":220,"thumbheight":165,"extmetadata":{"Artist":{"value":"<a href=\"//commons.wikimedia.org/wiki/User:Jana\">Jana &amp; Co</a>","source":"commons-desc-page"},"LicenseShortName":{"value":"CC BY-SA 4.0"}}}]},
 "100":{"pageid":100,"ns":6,"title":"File:Fireworks.gif","index":1,"imageinfo":[{"url":"https://upload.wikimedia.org/wikipedia/commons/1/1a/Fireworks.gif","size":1000,"width":200,"height":200,"mime":"image/gif","thumburl":"https://upload.wikimedia.org/wikipedia/commons/thumb/1/1a/Fireworks.gif/220px-Fireworks.gif","thumbwidth":220,"thumbheight":220}]},
 "300":{"pageid":300,"ns":6,"title":"File:Evil.gif","index":3,"imageinfo":[{"url":"https://evil.example.com/x.gif","size":10,"width":1,"height":1,"mime":"image/gif"}]},
 "400":{"pageid":400,"ns":6,"title":"File:Still.png","index":4,"imageinfo":[{"url":"https://app.psst.pro/gif/media/x.png","size":10,"width":1,"height":1,"mime":"image/png"}]},
 "500":{"pageid":500,"ns":6,"title":"File:Huge.gif","index":5,"imageinfo":[{"url":"https://app.psst.pro/gif/media/huge.gif","size":99000000,"width":4000,"height":3000,"mime":"image/gif"}]}
}}}`;

describe("PSST (R-2612, L2-13) Commons GIF parsing — iOS fixture", () => {
    it("parses in search order and keeps everything on the proxy", () => {
        const { items, nextOffset } = parseSearch(JSON.parse(commonsFixture));
        expect(items.map((i) => i.id)).toEqual([100, 200]);
        expect(nextOffset).toBe(20);
        const [fireworks, cat] = items;
        expect(fireworks.mediaUrl).toBe("https://app.psst.pro/gif/media/wikipedia/commons/1/1a/Fireworks.gif");
        expect(fireworks.thumbnailUrl).toBe(
            "https://app.psst.pro/gif/media/wikipedia/commons/thumb/1/1a/Fireworks.gif/220px-Fireworks.gif",
        );
        expect(gifFileName(cat)).toBe("Dancing cat.gif");
        expect([cat.width, cat.height, cat.size, cat.mimeType]).toEqual([480, 360, 345678, "image/gif"]);
        expect(cat.thumbnailWidth).toBe(220);
        expect(cat.artist).toBe("Jana & Co");
        expect(cat.license).toBe("CC BY-SA 4.0");
        expect(gifAttribution(cat)).toBe("Wikimedia Commons · CC BY-SA 4.0 · Jana & Co");
        expect(gifAttribution(fireworks)).toBe("Wikimedia Commons");
        for (const item of items) {
            expect(new URL(item.mediaUrl).host).toBe("app.psst.pro");
            expect(new URL(item.thumbnailUrl).host).toBe("app.psst.pro");
        }
    });

    it("format version 2 and empty answers", () => {
        const v2 = JSON.parse(
            '{"query":{"pages":[{"pageid":7,"title":"File:A","index":1,"imageinfo":[{"url":"https://app.psst.pro/gif/media/a.gif","size":5,"width":2,"height":3,"mime":"image/gif"}]}]}}',
        );
        const { items } = parseSearch(v2);
        expect(items.map(gifFileName)).toEqual(["A.gif"]);
        expect(items[0].thumbnailUrl).toBe(items[0].mediaUrl);
        expect(parseSearch({ batchcomplete: "" }).items).toEqual([]);
        expect(() => parseSearch("<html>")).toThrow(GifParseError);
    });

    it("URL rewriting", () => {
        expect(proxied("https://upload.wikimedia.org/wikipedia/commons/x/y/Z%C3%A1.gif")).toBe(
            "https://app.psst.pro/gif/media/wikipedia/commons/x/y/Z%C3%A1.gif",
        );
        expect(proxied("https://app.psst.pro/gif/media/a.gif")).toBe("https://app.psst.pro/gif/media/a.gif");
        expect(proxied("https://app.psst.pro/gif/thumb/a.gif")).toBe("https://app.psst.pro/gif/thumb/a.gif");
        expect(proxied("https://commons.wikimedia.org/wiki/File:A.gif")).toBeNull();
        expect(proxied("http://upload.wikimedia.org/a.gif")).toBeNull();
        expect(proxied(null)).toBeNull();
        expect(searchUrl(" mačka & pes ")).toBe("https://app.psst.pro/gif/search?q=ma%C4%8Dka%20%26%20pes");
        expect(searchUrl("cat", 30)).toBe("https://app.psst.pro/gif/search?q=cat&offset=30");
        expect(searchUrl("  ")).toBeNull();
    });

    it("the provider uses only the proxy, sends the Matrix token and caches", async () => {
        const seen: Array<{ url: string; auth: string | undefined }> = [];
        const fetchFn = async (url: string, init: RequestInit): Promise<Response> => {
            seen.push({ url, auth: (init.headers as Record<string, string>)["Authorization"] });
            if (new URL(url).pathname === "/gif/search") return new Response(commonsFixture, { status: 200 });
            return new Response(new Uint8Array([0x47, 0x49, 0x46]), { status: 200 });
        };
        const provider = new CommonsGifProvider(() => "tok", undefined, fetchFn);
        const { items } = await provider.search("cat");
        expect(items.length).toBe(2);
        await provider.data(items[0].thumbnailUrl);
        await provider.data(items[0].thumbnailUrl);
        expect(seen.length).toBe(2);
        expect(seen.every((s) => new URL(s.url).host === "app.psst.pro" && s.auth === "Bearer tok")).toBe(true);
        await expect(provider.data("https://upload.wikimedia.org/x.gif")).rejects.toEqual(
            new GifProviderError("invalidRequest"),
        );
        const noSession = new CommonsGifProvider(() => null, undefined, fetchFn);
        await expect(noSession.search("cat")).rejects.toMatchObject({ kind: "noSession" });
        const forbidden = new CommonsGifProvider(
            () => "tok",
            undefined,
            async () => new Response("", { status: 401 }),
        );
        await expect(forbidden.search("cat")).rejects.toMatchObject({ kind: "http", status: 401 });
    });
});
