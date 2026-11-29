/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-13): GIF search through the psst server proxy (never directly to the provider) — port of iOS
 * CommonsGif.swift.
 *
 *   GET https://app.psst.pro/gif/search?q=<query>&offset=<n>   Authorization: Bearer <Matrix access token>
 *       → the Wikimedia Commons API JSON, every upload.wikimedia.org URL rewritten to https://app.psst.pro/gif/media/
 *   GET https://app.psst.pro/gif/media/<path>, /gif/thumb/<path>   same header → the bytes (cached on the server)
 *
 * Wikimedia Commons: no API key, no tracking, freely licensed. Any media URL outside the proxy is rewritten
 * (upload.wikimedia.org) or dropped. The chosen GIF is sent as an encrypted `m.image` (image/gif) whose body is the
 * file name; license and author are shown in the picker.
 */

export const DEFAULT_PROXY_BASE = "https://app.psst.pro/gif/";
export const PROVIDER_MEDIA_PREFIX = "https://upload.wikimedia.org/";
/** GIFs larger than this are not offered. */
export const GIF_MAX_SIZE = 15 * 1024 * 1024;

export interface GifItem {
    id: number;
    /** "File:Dancing cat.gif" */
    title: string;
    mediaUrl: string;
    thumbnailUrl: string;
    width: number;
    height: number;
    size: number;
    mimeType: string;
    thumbnailWidth?: number;
    thumbnailHeight?: number;
    artist?: string;
    license?: string;
}

function withSlash(base: string): string {
    return base.endsWith("/") ? base : base + "/";
}

export function mediaPrefix(base = DEFAULT_PROXY_BASE): string {
    return withSlash(base) + "media/";
}

export function thumbPrefix(base = DEFAULT_PROXY_BASE): string {
    return withSlash(base) + "thumb/";
}

/** Whether a URL may be fetched (with the Matrix token): only the proxy's media and thumbnail paths. */
export function isProxyMediaUrl(url: string, base = DEFAULT_PROXY_BASE): boolean {
    return url.startsWith(mediaPrefix(base)) || url.startsWith(thumbPrefix(base));
}

/** Proxy URLs pass, provider URLs are rewritten to the proxy, everything else is refused. */
export function proxied(url: unknown, base = DEFAULT_PROXY_BASE): string | null {
    if (typeof url !== "string") return null;
    if (isProxyMediaUrl(url, base)) return url;
    if (url.startsWith(PROVIDER_MEDIA_PREFIX)) return mediaPrefix(base) + url.slice(PROVIDER_MEDIA_PREFIX.length);
    return null;
}

export function searchUrl(query: string, offset = 0, base = DEFAULT_PROXY_BASE): string | null {
    const trimmed = query.trim();
    if (!trimmed) return null;
    const offsetPart = offset > 0 ? `&offset=${Math.floor(offset)}` : "";
    return `${withSlash(base)}search?q=${encodeURIComponent(trimmed)}${offsetPart}`;
}

/** The file name used as the readable `body` of the sent `m.image` ("Dancing cat.gif"). */
export function gifFileName(item: Pick<GifItem, "title">): string {
    let name = item.title.startsWith("File:") ? item.title.slice(5) : item.title;
    name = name.replace(/\//g, "_");
    if (!name.toLowerCase().endsWith(".gif")) name += ".gif";
    return name;
}

/** "Wikimedia Commons · CC BY-SA 4.0 · Author" */
export function gifAttribution(item: Pick<GifItem, "license" | "artist">, provider = "Wikimedia Commons"): string {
    return [provider, item.license, item.artist].filter((p): p is string => !!p).join(" · ");
}

/** Strips HTML tags and decodes the common entities (Commons `Artist` is HTML). */
export function plainText(html: string): string {
    let text = html.replace(/<[^>]+>/g, "");
    const entities: Record<string, string> = {
        "&amp;": "&",
        "&lt;": "<",
        "&gt;": ">",
        "&quot;": '"',
        "&#39;": "'",
        "&nbsp;": " ",
    };
    text = text.replace(/&amp;|&lt;|&gt;|&quot;|&#39;|&nbsp;/g, (e) => entities[e]);
    return text.split(/\s+/).filter(Boolean).join(" ");
}

function num(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export class GifParseError extends Error {}

/** Parses the Commons answer (formatversion 1 `pages` object or 2 array), in search order. */
export function parseSearch(json: unknown, base = DEFAULT_PROXY_BASE): { items: GifItem[]; nextOffset: number | null } {
    if (!json || typeof json !== "object" || Array.isArray(json)) throw new GifParseError("invalid JSON");
    const root = json as Record<string, unknown>;
    const cont = root["continue"] as Record<string, unknown> | undefined;
    const nextOffset = num(cont?.["gsroffset"]) ?? null;
    const query = root["query"] as Record<string, unknown> | undefined;
    if (!query) return { items: [], nextOffset: null };
    const rawPages = query["pages"];
    const pages: Record<string, unknown>[] = Array.isArray(rawPages)
        ? (rawPages as Record<string, unknown>[])
        : rawPages && typeof rawPages === "object"
          ? (Object.values(rawPages) as Record<string, unknown>[])
          : [];
    const sorted = [...pages].sort(
        (a, b) => (num(a["index"]) ?? Number.MAX_SAFE_INTEGER) - (num(b["index"]) ?? Number.MAX_SAFE_INTEGER),
    );
    const items: GifItem[] = [];
    for (const page of sorted) {
        const info = (page["imageinfo"] as Record<string, unknown>[] | undefined)?.[0];
        const id = num(page["pageid"]);
        const title = page["title"];
        if (!info || id === undefined || typeof title !== "string") continue;
        if (info["mime"] !== "image/gif") continue;
        const mediaUrl = proxied(info["url"], base);
        if (!mediaUrl) continue;
        const size = num(info["size"]) ?? 0;
        if (size > GIF_MAX_SIZE) continue;
        const metadata = info["extmetadata"] as Record<string, { value?: unknown }> | undefined;
        const meta = (key: string): string | undefined => {
            const value = metadata?.[key]?.value;
            if (typeof value !== "string") return undefined;
            const text = plainText(value);
            return text || undefined;
        };
        items.push({
            id,
            title,
            mediaUrl,
            thumbnailUrl: proxied(info["thumburl"], base) ?? mediaUrl,
            width: num(info["width"]) ?? 0,
            height: num(info["height"]) ?? 0,
            size,
            mimeType: "image/gif",
            thumbnailWidth: num(info["thumbwidth"]),
            thumbnailHeight: num(info["thumbheight"]),
            artist: meta("Artist"),
            license: meta("LicenseShortName"),
        });
    }
    return { items, nextOffset };
}
