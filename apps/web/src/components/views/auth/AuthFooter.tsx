/*
Copyright 2019-2024 New Vector Ltd.
Copyright 2019 The Matrix.org Foundation C.I.C.
Copyright 2015, 2016 OpenMarket Ltd

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, type ReactElement } from "react";

import SdkConfig from "../../../SdkConfig";
import { PSST_COPYRIGHT } from "../../../utils/psstCopyright";

const AuthFooter = (): ReactElement => {
    const brandingConfig = SdkConfig.getObject("branding");
    const links = brandingConfig?.get("auth_footer_links") ?? [
        { text: "Blog", url: "https://element.io/blog" },
        { text: "Mastodon", url: "https://mastodon.matrix.org/@Element" },
        { text: "GitHub", url: "https://github.com/element-hq/element-web" },
    ];

    const authFooterLinks: JSX.Element[] = [];
    for (const linkEntry of links) {
        authFooterLinks.push(
            <a href={linkEntry.url} key={linkEntry.text} target="_blank" rel="noreferrer noopener">
                {linkEntry.text}
            </a>,
        );
    }

    // PSST: the footer only shows the links from config.json (our source code links) and psst's own copyright
    // (D99); the hardcoded "Powered by Matrix" link to matrix.org is dropped.
    return (
        <footer className="mx_AuthFooter" role="contentinfo">
            {authFooterLinks}
            <span>{PSST_COPYRIGHT}</span>
        </footer>
    );
};

export default AuthFooter;
