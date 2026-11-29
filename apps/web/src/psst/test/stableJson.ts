/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/** JSON with sorted keys, like the iOS codecs' `JSONSerialization` with `.sortedKeys` — to compare with iOS tests. */
export function stableJson(value: unknown): string {
    if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
    if (value && typeof value === "object") {
        const entries = Object.keys(value as Record<string, unknown>)
            .sort()
            .map((k) => JSON.stringify(k) + ":" + stableJson((value as Record<string, unknown>)[k]));
        return "{" + entries.join(",") + "}";
    }
    return JSON.stringify(value);
}
