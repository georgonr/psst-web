/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, C/H): „Pomocník / Help“ — the list of topics, each opening its psst.pro page in the system browser
 * (desktop: the default browser; web: a new tab) — and the „Viac v pomocníkovi / More in Help“ link.
 */

import React, { type JSX } from "react";

import { _t, _td, getCurrentLanguage } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import Modal from "../../Modal";
import { docsUrl, PSST_HELP_TOPICS, type PsstHelpTopic } from "./helpTopics";

/** The topic titles (`psst_help|topic_<slug with _>`), listed literally for the i18n tooling. */
const TOPIC_TITLES: Record<PsstHelpTopic, TranslationKey> = {
    "first-steps": _td("psst_help|topic_first_steps"),
    "account": _td("psst_help|topic_account"),
    "verification": _td("psst_help|topic_verification"),
    "chats": _td("psst_help|topic_chats"),
    "groups": _td("psst_help|topic_groups"),
    "channels": _td("psst_help|topic_channels"),
    "communities": _td("psst_help|topic_communities"),
    "threads": _td("psst_help|topic_threads"),
    "walkie-talkie": _td("psst_help|topic_walkie_talkie"),
    "calls": _td("psst_help|topic_calls"),
    "round-video": _td("psst_help|topic_round_video"),
    "screen-protection": _td("psst_help|topic_screen_protection"),
    "welcome": _td("psst_help|topic_welcome"),
    "lora": _td("psst_help|topic_lora"),
    "notifications": _td("psst_help|topic_notifications"),
    "desktop-web": _td("psst_help|topic_desktop_web"),
    "install": _td("psst_help|topic_install"),
    "privacy": _td("psst_help|topic_privacy"),
    "faq": _td("psst_help|topic_faq"),
    "changelog": _td("psst_help|topic_changelog"),
};

/** The help URL for the current UI language. */
export function psstDocsUrl(slug?: PsstHelpTopic): string {
    return docsUrl(getCurrentLanguage(), slug);
}

/** Opens a help page outside the app (Electron routes target=_blank links to the system browser). */
export function openPsstDocs(slug?: PsstHelpTopic): void {
    window.open(psstDocsUrl(slug), "_blank", "noopener,noreferrer");
}

/** The topic links and the documentation index link (dialog and Settings → Help & About). */
export function PsstHelpTopics(): JSX.Element {
    return (
        <>
            <ul className="mx_PsstHelpTopics" data-testid="psst-help-topics">
                {PSST_HELP_TOPICS.map((slug) => (
                    <li key={slug}>
                        <a href={psstDocsUrl(slug)} target="_blank" rel="noreferrer noopener">
                            {_t(TOPIC_TITLES[slug])}
                        </a>
                    </li>
                ))}
            </ul>
            <p className="mx_PsstHelpTopics_docs">
                <a href={psstDocsUrl()} target="_blank" rel="noreferrer noopener" data-testid="psst-help-docs">
                    {_t("psst_help|documentation")} ↗
                </a>
            </p>
        </>
    );
}

export function PsstHelpDialog({ onFinished }: { onFinished: () => void }): JSX.Element {
    return (
        <BaseDialog
            className="mx_PsstHelpDialog"
            title={_t("psst_help|title")}
            onFinished={onFinished}
            contentId="mx_PsstHelpDialog_content"
        >
            <div className="mx_Dialog_content" id="mx_PsstHelpDialog_content">
                <p className="mx_PsstHint">{_t("psst_help|intro")}</p>
                <PsstHelpTopics />
            </div>
        </BaseDialog>
    );
}

export function showPsstHelp(): void {
    Modal.createDialog(PsstHelpDialog, {});
}

/** „Viac v pomocníkovi“: a small link to one help page. */
export function PsstHelpMoreLink({ topic }: { topic: PsstHelpTopic }): JSX.Element {
    return (
        <a
            className="mx_PsstHelpMore"
            href={psstDocsUrl(topic)}
            target="_blank"
            rel="noreferrer noopener"
            data-testid={`psst-help-more-${topic}`}
        >
            {_t("psst_help|more")}
        </a>
    );
}
