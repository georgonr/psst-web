/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, expect, it } from "vitest";
import { registerTranslations, setLocale, _t } from "@element-hq/web-shared-components";

import { psstPluralizer, psstPluralTranslations } from "./psstPlural";

// PSST (R-2701): live QA showed "2 odberateľov" in a channel banner — the Slovak "few" form was never chosen.
describe("psst plural forms", () => {
    const subscribers = { one: "%(count)s odberateľ", few: "%(count)s odberatelia", other: "%(count)s odberateľov" };

    it("picks the Slovak CLDR forms", () => {
        const sk = psstPluralizer("sk");
        expect(sk(subscribers, 1)).toBe("%(count)s odberateľ");
        for (const n of [2, 3, 4]) expect(sk(subscribers, n)).toBe("%(count)s odberatelia");
        for (const n of [0, 5, 11, 22, 101]) expect(sk(subscribers, n)).toBe("%(count)s odberateľov");
    });

    it("keeps English one/other and an explicit zero", () => {
        const en = psstPluralizer("en");
        expect(en({ one: "one", other: "other" }, 1)).toBe("one");
        expect(en({ one: "one", other: "other" }, 2)).toBe("other");
        expect(en({ zero: "none", one: "one", other: "other" }, 0)).toBe("none");
        // a missing few form uses other; a missing other stays undefined (counterpart then falls back to English)
        expect(psstPluralizer("sk")({ one: "1", other: "n" }, 3)).toBe("n");
        expect(psstPluralizer("sk")({ one: "1" }, 5)).toBeUndefined();
    });

    it("is used by _t once registered for the language", () => {
        registerTranslations("sk", { psst_plural_test: { count: subscribers } });
        registerTranslations("sk", psstPluralTranslations("sk"));
        setLocale("sk");
        try {
            expect(_t("psst_plural_test|count" as never, { count: 3 })).toBe("3 odberatelia");
            expect(_t("psst_plural_test|count" as never, { count: 5 })).toBe("5 odberateľov");
            expect(_t("psst_plural_test|count" as never, { count: 1 })).toBe("1 odberateľ");
        } finally {
            setLocale("en");
        }
    });
});
