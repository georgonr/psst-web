/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-13): the proxy client. Every request carries the Matrix access token (`Authorization: Bearer`),
 * so `<img src>` can't be used: bytes are fetched and shown through `blob:` URLs. The web app runs on
 * app.psst.pro (same origin as the proxy, no CORS needed); psst desktop (origin `vector://vector`) needs CORS
 * headers on /gif/* (see the R-2612 report).
 */

import { type GifItem, DEFAULT_PROXY_BASE, isProxyMediaUrl, parseSearch, searchUrl } from "./commonsGif";

export class GifProviderError extends Error {
    public constructor(
        public readonly kind: "noSession" | "invalidRequest" | "http" | "network",
        public readonly status?: number,
    ) {
        super(kind + (status ? ` ${status}` : ""));
    }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class CommonsGifProvider {
    private readonly cache = new Map<string, Blob>();
    private cacheBytes = 0;

    public constructor(
        private readonly accessToken: () => string | null | undefined,
        public readonly base: string = DEFAULT_PROXY_BASE,
        private readonly fetchFn: FetchLike = (url, init) => fetch(url, init),
    ) {}

    private headers(): HeadersInit {
        const token = this.accessToken();
        if (!token) throw new GifProviderError("noSession");
        return { Authorization: `Bearer ${token}` };
    }

    public async search(query: string, offset = 0): Promise<{ items: GifItem[]; nextOffset: number | null }> {
        const url = searchUrl(query, offset, this.base);
        if (!url) return { items: [], nextOffset: null };
        const headers = this.headers();
        let response: Response;
        try {
            response = await this.fetchFn(url, { headers, credentials: "omit", referrerPolicy: "no-referrer" });
        } catch {
            throw new GifProviderError("network");
        }
        if (response.status !== 200) throw new GifProviderError("http", response.status);
        return parseSearch(await response.json(), this.base);
    }

    /** GIF / thumbnail bytes — only for URLs on the proxy. */
    public async data(url: string): Promise<Blob> {
        const cached = this.cache.get(url);
        if (cached) return cached;
        if (!isProxyMediaUrl(url, this.base)) throw new GifProviderError("invalidRequest");
        const headers = this.headers();
        let response: Response;
        try {
            response = await this.fetchFn(url, { headers, credentials: "omit", referrerPolicy: "no-referrer" });
        } catch {
            throw new GifProviderError("network");
        }
        if (response.status !== 200) throw new GifProviderError("http", response.status);
        const blob = await response.blob();
        if (this.cacheBytes + blob.size > 40 * 1024 * 1024) {
            this.cache.clear();
            this.cacheBytes = 0;
        }
        this.cache.set(url, blob);
        this.cacheBytes += blob.size;
        return blob;
    }
}
