/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, C/H): help lives on the web — `https://psst.pro/docs/<sk|en>/<slug>`, `<lang>` = `sk` when the UI
 * is Slovak, else `en`. The app only lists the topics and opens their pages (no duplicated text).
 */

export const PSST_DOCS_BASE = "https://psst.pro/docs/";

/** The topic slugs in the order of the spec (C/H), with their i18n keys (`psst_help|topic_<key>`). */
export const PSST_HELP_TOPICS = [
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
] as const;

export type PsstHelpTopic = (typeof PSST_HELP_TOPICS)[number];

/** `sk` for a Slovak UI (`sk`, `sk-SK`, `sk_SK`), else `en`. */
export function docsLanguage(uiLanguage: string | null | undefined): "sk" | "en" {
    return /^sk([-_]|$)/i.test(uiLanguage ?? "") ? "sk" : "en";
}

/** The documentation index (`slug` omitted) or a topic page. */
export function docsUrl(uiLanguage: string | null | undefined, slug?: PsstHelpTopic): string {
    return `${PSST_DOCS_BASE}${docsLanguage(uiLanguage)}/${slug ?? ""}`;
}

/** The i18n key suffix of a topic title (`first-steps` → `topic_first_steps`). */
export function topicKey(slug: PsstHelpTopic): string {
    return "topic_" + slug.replace(/-/g, "_");
}
