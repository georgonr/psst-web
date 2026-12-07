/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701): plural forms by the CLDR rules of the language (Intl.PluralRules).
 *
 * counterpart's built-in pluralizer only knows English (`zero` / `one` / `other`), so the Slovak `few` forms in the
 * translation files were never used: "2 odberateľov" instead of "2 odberatelia", "3 komentárov" instead of
 * "3 komentáre" (found in the live QA). Registered for every language next to its translations.
 */

type PluralEntry = Record<string, string | undefined>;

export function psstPluralizer(language: string): (entry: PluralEntry, count: number) => string | undefined {
    let rules: Intl.PluralRules | undefined;
    try {
        rules = new Intl.PluralRules(language.replace("_", "-"));
    } catch {
        rules = undefined;
    }
    return (entry, count) => {
        if (count === 0 && entry["zero"] !== undefined) return entry["zero"];
        const category = rules?.select(count) ?? (count === 1 ? "one" : "other");
        // a missing few/many/two form uses the language's own "other" (as before); a missing one/other stays
        // undefined, so counterpart falls back to the English string as it always did
        if (entry[category] !== undefined) return entry[category];
        return category === "one" || category === "other" ? undefined : entry["other"];
    };
}

/** The counterpart translations object that installs the pluralizer for a language. */
export function psstPluralTranslations(language: string): object {
    return { counterpart: { pluralize: psstPluralizer(language) } };
}
