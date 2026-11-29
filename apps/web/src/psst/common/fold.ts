/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-14): text folding shared by the local search and the custom contact names — lower case without
 * diacritics, like iOS `TextNormalizer.fold` (`.caseInsensitive, .diacriticInsensitive, .widthInsensitive`):
 * "Čakám na Ľuboša" → "cakam na lubosa", "čierna" ↔ "cierna".
 */

/** Letters that Unicode does not decompose into base + combining mark. */
const EXTRA_FOLDS: Record<string, string> = {
    ł: "l",
    đ: "d",
    ð: "d",
    ø: "o",
    ħ: "h",
    ı: "i",
    ŧ: "t",
    ß: "ss",
    æ: "ae",
    œ: "oe",
};

export function fold(text: string): string {
    return text
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[łđðøħıŧßæœ]/g, (c) => EXTRA_FOLDS[c] ?? c);
}

const WORD_SPLIT = /[^\p{L}\p{N}]+/u;

/** The search words of a query, folded; punctuation separates words. */
export function tokens(query: string): string[] {
    return fold(query)
        .split(WORD_SPLIT)
        .filter((w) => w.length > 0);
}

export function containsLink(text: string): boolean {
    return /\b(https?:\/\/|www\.)\S+/i.test(text);
}

/** Whether every word of `query` is a prefix of some word of `text` (both folded). Empty query: false. */
export function matchesAllPrefixes(text: string, query: string): boolean {
    const needles = tokens(query);
    if (needles.length === 0) return false;
    const words = tokens(text);
    return needles.every((needle) => words.some((word) => word.startsWith(needle)));
}

/** Diacritics- and case-insensitive substring match (custom contact names in lists). */
export function foldedIncludes(text: string, query: string): boolean {
    const q = fold(query.trim());
    if (!q) return false;
    return fold(text).includes(q);
}

export interface Snippet {
    text: string;
    /** Highlighted [start, end) character offsets into `text`. */
    highlights: Array<[number, number]>;
}

/**
 * A short excerpt around the first matching word with every word-prefix match highlighted (diacritics-insensitive),
 * like iOS `TextNormalizer.snippet`.
 */
export function snippet(body: string, query: string, radius = 60): Snippet {
    const characters = Array.from(body.replace(/\n/g, " "));
    const foldedText: string[] = [];
    const originOf: number[] = [];
    characters.forEach((c, index) => {
        for (const f of Array.from(fold(c))) {
            foldedText.push(f);
            originOf.push(index);
        }
    });
    const isWordChar = (c: string): boolean => /[\p{L}\p{N}]/u.test(c);
    let matches: Array<[number, number]> = [];
    for (const token of tokens(query)) {
        const needle = Array.from(token);
        if (needle.length === 0 || needle.length > foldedText.length) continue;
        let start = 0;
        while (start + needle.length <= foldedText.length) {
            let equal = true;
            for (let i = 0; i < needle.length; i++) {
                if (foldedText[start + i] !== needle[i]) {
                    equal = false;
                    break;
                }
            }
            if (equal && (start === 0 || !isWordChar(foldedText[start - 1]))) {
                matches.push([originOf[start], originOf[start + needle.length - 1] + 1]);
                start += needle.length;
            } else {
                start += 1;
            }
        }
    }
    matches = mergeRanges(matches);
    const first = matches[0]?.[0] ?? 0;
    const from = Math.max(0, first - Math.floor(radius / 3));
    const to = Math.min(characters.length, Math.max(from + radius, (matches[0]?.[1] ?? 0) + radius));
    let text = characters.slice(from, to).join("");
    let offset = -from;
    if (from > 0) {
        text = "…" + text;
        offset += 1;
    }
    if (to < characters.length) text += "…";
    const highlights = matches
        .filter(([lower, upper]) => lower >= from && upper <= to)
        .map(([lower, upper]): [number, number] => [lower + offset, upper + offset]);
    return { text, highlights };
}

function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
    const result: Array<[number, number]> = [];
    for (const range of [...ranges].sort((a, b) => a[0] - b[0])) {
        const last = result[result.length - 1];
        if (last && range[0] <= last[1]) {
            last[1] = Math.max(last[1], range[1]);
        } else {
            result.push([range[0], range[1]]);
        }
    }
    return result;
}
