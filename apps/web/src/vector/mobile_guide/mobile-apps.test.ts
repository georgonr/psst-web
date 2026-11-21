/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, beforeEach } from "vitest";

import { MobileAppVariant, mobileApps, updateMobilePage } from "./mobile-apps.ts";

// PSST (D94): the mobile guide shows psst, not Element / Element X
describe("updateMobilePage (psst)", () => {
    beforeEach(() => {
        document.head.innerHTML = `<meta name="apple-itunes-app" content="app-id=id1631335820" />`;
        document.body.innerHTML = `
            <p id="header_title">Join psst.</p>
            <h1 id="step1_heading">Download psst</h1>
            <a id="app_store_link"></a><a id="play_store_link"></a>
            <p id="f_droid_section"><a id="f_droid_link"></a></p>
            <div id="step2_container" style="display: none"><a id="deep_link_button"></a></div>`;
    });

    it("names psst, links the psst download page and has no Element sign-in deep link", () => {
        updateMobilePage(mobileApps[MobileAppVariant.Psst], "https://mobile.element.io", "psst.pro");

        expect(document.getElementById("header_title")!.innerText).toBe("Join psst.pro on psst");
        expect(document.getElementById("step1_heading")!.innerHTML).toBe("Download psst");
        expect((document.getElementById("app_store_link") as HTMLAnchorElement).href).toBe(
            "https://app.psst.pro/download/",
        );
        expect(document.getElementById("f_droid_section")!.style.display).toBe("none");
        expect(document.getElementById("step2_container")!.style.display).toBe("none");
        expect(document.querySelector('meta[name="apple-itunes-app"]')).toBeNull();
        expect(document.body.innerHTML).not.toContain("Element");
    });
});
