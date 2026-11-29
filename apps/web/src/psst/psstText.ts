/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612): small text / JSON helpers shared by the L2 features (channels, topics, checklists, folders, saved
 * messages, no forwarding). They mirror the helpers of the psst iOS packages (PsstRooms `PsstJSON`, `PsstRoomsText`)
 * so that limits and fallbacks are the same on every platform.
 */

/** A plain JSON object (not an array, not null). */
export type JsonObject = Record<string, unknown>;

export function isJsonObject(value: unknown): value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `true` / `false`, also from a number (NSNumber semantics on iOS), otherwise undefined. */
export function jsonBool(value: unknown): boolean | undefined {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    return undefined;
}

/** An integer from a JSON number, otherwise undefined. */
export function jsonInt(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

/** The strings of a JSON array (other values dropped). */
export function jsonStrings(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

let segmenter: Intl.Segmenter | null | undefined;

/** User-perceived characters (grapheme clusters), like Swift's `String` counting. */
export function graphemes(text: string): string[] {
    if (segmenter === undefined) {
        segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter() : null;
    }
    if (segmenter) return Array.from(segmenter.segment(text), (s) => s.segment);
    return Array.from(text);
}

/** The first `limit` characters of `text` (grapheme clusters). */
export function prefixChars(text: string, limit: number): string {
    const chars = graphemes(text);
    return chars.length <= limit ? text : chars.slice(0, limit).join("");
}

/** Swift `.whitespaces` trimming (spaces and tabs, not newlines). */
export function trimSpaces(text: string): string {
    return text.replace(/^[^\S\r\n]+|[^\S\r\n]+$/g, "");
}

/** Swift's `isNewline` / `.newlines` characters (CR LF, LF, VT, FF, CR, NEL, LS, PS). */
export const LINE_BREAKS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;

/** The lines of `text` joined with single spaces (empty lines dropped), trimmed. */
export function singleLine(text: string): string {
    return trimSpaces(
        text
            .split(LINE_BREAKS)
            .filter((line) => line.length > 0)
            .join(" "),
    );
}

/** The first `limit` characters of a single-line version of `text`, with an ellipsis when cut. */
export function excerpt(text: string, limit = 120): string {
    const line = singleLine(text);
    if (graphemes(line).length <= limit) return line;
    return trimSpaces(prefixChars(line, limit)) + "…";
}

/** The server part of a Matrix user ID (`@alice:psst.pro` → `psst.pro`). */
export function serverNameOfUserId(userId: string): string | undefined {
    const colon = userId.indexOf(":");
    if (colon < 0) return undefined;
    const server = userId.slice(colon + 1);
    return server.length > 0 ? server : undefined;
}

export function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
