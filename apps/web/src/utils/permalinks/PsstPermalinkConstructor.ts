/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import PermalinkConstructor, { PermalinkParts } from "./PermalinkConstructor";

/**
 * PSST (D111): psst's own shareable link format, used instead of upstream's MatrixToPermalinkConstructor links.
 *
 *   user          https://psst.pro/u/@alice:psst.pro
 *   room (alias)  https://psst.pro/r/%23general:psst.pro
 *   room (id)     https://psst.pro/r/!AbCd:psst.pro?via=psst.pro
 *   event         https://psst.pro/r/!AbCd:psst.pro/$evtId?via=psst.pro
 *   community     https://psst.pro/c/!Space:psst.pro?via=psst.pro      (PSST (R-2701): a space; `via` always)
 *
 * Each identifier is one path segment, encoded like `encodeURIComponent` except that `@ ! $ :` stay literal
 * (so `#` becomes `%23`). `via` is only added for room-ID links.
 *
 * Besides the generated form, the parser accepts the fragment form (`/r/#general:psst.pro[/$evt]`), the
 * `www.` host and URLs without a scheme.
 *
 * Selected by `getPermalinkConstructor` when config `permalink_prefix` is `https://psst.pro`; the parser
 * is always active, so psst links open inside the client whatever the config says.
 */

export const PSST_PERMALINK_HOST = "psst.pro";
export const PSST_PERMALINK_BASE_URL = `https://${PSST_PERMALINK_HOST}`;

/**
 * The hosts whose `permalink_prefix` selects the psst link format (and which the parser accepts).
 */
export const PSST_PERMALINK_HOSTS = [PSST_PERMALINK_HOST, `www.${PSST_PERMALINK_HOST}`];

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Matches `[http(s)://][www.]psst.pro/(u|r|c)/<rest>`; group 1 is the kind, group 2 everything after it.
 * PSST (R-2701): `c` is a community (space) link; it parses like a room link and the room view shows the community
 * preview once the room summary says it is a space (the same as for a `/r/` link to a space).
 */
const PSST_PERMALINK_REGEX = new RegExp(
    `^(?:https?://)?(?:www\\.)?${escapeRegExp(PSST_PERMALINK_HOST)}/([urc])/(.*)$`,
    "is",
);

/**
 * Encodes one identifier as a single path segment: like `encodeURIComponent`, but `@ ! $ :` stay literal.
 * `encodeURIComponent` never encodes `!`.
 */
export function encodePsstSegment(identifier: string): string {
    return encodeURIComponent(identifier).replace(/%40/g, "@").replace(/%24/g, "$").replace(/%3A/gi, ":");
}

/**
 * Whether the given `permalink_prefix` selects the psst link format.
 */
export function isPsstPermalinkPrefix(prefix: string | undefined | null): prefix is string {
    if (!prefix) return false;
    try {
        const url = new URL(prefix);
        return (
            (url.protocol === "https:" || url.protocol === "http:") &&
            PSST_PERMALINK_HOSTS.includes(url.hostname.toLowerCase()) &&
            (url.pathname === "/" || url.pathname === "")
        );
    } catch {
        return false;
    }
}

/**
 * Whether the string looks like a psst user/room/community link (`psst.pro/u/…`, `psst.pro/r/…`, `psst.pro/c/…`).
 */
export function isPsstPermalink(url: string): boolean {
    return !!url && PSST_PERMALINK_REGEX.test(url);
}

function decodeSegment(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

function parseVia(query: string): string[] {
    if (!query) return [];
    return query
        .split("&")
        .map((pair) => pair.split("="))
        .filter(([key, value]) => key === "via" && !!value)
        .map(([, value]) => decodeSegment(value.replace(/\+/g, " ")));
}

export default class PsstPermalinkConstructor extends PermalinkConstructor {
    private readonly baseUrl: string;

    public constructor(baseUrl: string = PSST_PERMALINK_BASE_URL) {
        super();
        this.baseUrl = baseUrl.replace(/\/+$/, "");
    }

    public forEvent(roomId: string, eventId: string, serverCandidates: string[] = []): string {
        return (
            `${this.baseUrl}/r/${encodePsstSegment(roomId)}/${encodePsstSegment(eventId)}` +
            this.viaFor(roomId, serverCandidates)
        );
    }

    public forRoom(roomIdOrAlias: string, serverCandidates: string[] = []): string {
        return `${this.baseUrl}/r/${encodePsstSegment(roomIdOrAlias)}${this.viaFor(roomIdOrAlias, serverCandidates)}`;
    }

    /** PSST (R-2701): the community (space) link; `via` is added for IDs and aliases alike, as the spec shows it. */
    public forCommunity(spaceIdOrAlias: string, serverCandidates: string[] = []): string {
        return `${this.baseUrl}/c/${encodePsstSegment(spaceIdOrAlias)}${this.encodeServerCandidates(serverCandidates)}`;
    }

    public forUser(userId: string): string {
        return `${this.baseUrl}/u/${encodePsstSegment(userId)}`;
    }

    public forEntity(entityId: string): string {
        if (entityId[0] === "!" || entityId[0] === "#") {
            return this.forRoom(entityId);
        } else if (entityId[0] === "@") {
            return this.forUser(entityId);
        } else throw new Error("Unrecognized entity");
    }

    public isPermalinkHost(testHost: string): boolean {
        return PSST_PERMALINK_HOSTS.includes(testHost.toLowerCase());
    }

    public encodeServerCandidates(candidates?: string[]): string {
        if (!candidates || candidates.length === 0) return "";
        return `?via=${candidates.map((c) => encodeURIComponent(c)).join("&via=")}`;
    }

    public parsePermalink(fullUrl: string): PermalinkParts {
        const match = fullUrl ? PSST_PERMALINK_REGEX.exec(fullUrl.trim()) : null;
        if (!match) {
            throw new Error("Does not appear to be a permalink");
        }
        const kind = match[1].toLowerCase();
        let rest = match[2];

        let fragmentForm = false;
        if (rest.startsWith("#")) {
            // Fragment form: https://psst.pro/r/#general:psst.pro[/$evt][?via=…]
            fragmentForm = true;
            rest = rest.substring(1);
        } else {
            // Generated form: anything after a literal `#` is a URL fragment we don't care about.
            const hashIndex = rest.indexOf("#");
            if (hashIndex >= 0) rest = rest.substring(0, hashIndex);
        }

        const queryIndex = rest.indexOf("?");
        const path = queryIndex >= 0 ? rest.substring(0, queryIndex) : rest;
        const query = queryIndex >= 0 ? rest.substring(queryIndex + 1) : "";

        const segments = path
            .split("/")
            .filter((s) => s.length > 0)
            .map(decodeSegment);
        if (segments.length === 0) {
            throw new Error("URL is missing parts");
        }
        if (fragmentForm) segments[0] = `#${segments[0]}`;

        const entity = segments[0];
        if (kind === "u") {
            if (entity[0] !== "@" || segments.length > 1) throw new Error("Not a psst user link");
            return PermalinkParts.forUser(entity);
        }

        if (entity[0] !== "#" && entity[0] !== "!") throw new Error("Not a psst room link");
        const via = parseVia(query);
        if (kind === "c") {
            if (segments.length > 1) throw new Error("Not a psst community link");
            return PermalinkParts.forRoom(entity, via);
        }
        if (segments.length === 1) {
            return PermalinkParts.forRoom(entity, via);
        }
        // Rejoin the rest because v3 event IDs can contain slashes (when they were not percent-encoded).
        const eventId = segments.slice(1).join("/");
        if (eventId[0] !== "$") throw new Error("Not a psst event link");
        return PermalinkParts.forEvent(entity, eventId, via);
    }

    private viaFor(roomIdOrAlias: string, serverCandidates?: string[]): string {
        // `via` only makes sense (and is only specified) for room-ID links; aliases are routable on their own.
        if (roomIdOrAlias[0] !== "!") return "";
        return this.encodeServerCandidates(serverCandidates);
    }
}
