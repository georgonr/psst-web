/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useState } from "react";

import { _t } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import DialogButtons from "../../components/views/elements/DialogButtons";
import Field from "../../components/views/elements/Field";
import { normalizedTopicTitle, PSST_TOPIC_MAX_TITLE_LENGTH } from "./topics";

interface Props {
    /** Set when renaming. */
    initialTitle?: string;
    /** Sends the topic; rejects on failure. */
    onSave: (title: string) => Promise<void>;
    onFinished: (saved?: boolean) => void;
}

/** PSST (R-2612, L2-04): "New topic" / "Rename topic". */
export function PsstTopicEditorDialog({ initialTitle, onSave, onFinished }: Props): JSX.Element {
    const [title, setTitle] = useState(initialTitle ?? "");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const isRename = initialTitle !== undefined;
    const normalized = normalizedTopicTitle(title);

    const save = async (): Promise<void> => {
        if (!normalized) return;
        setBusy(true);
        setError(null);
        try {
            await onSave(normalized);
            onFinished(true);
        } catch {
            setError(_t("psst_rooms|topics_failed"));
            setBusy(false);
        }
    };

    return (
        <BaseDialog
            title={isRename ? _t("psst_rooms|topics_rename") : _t("psst_rooms|topics_new")}
            onFinished={() => onFinished(false)}
            contentId="mx_PsstTopicEditorDialog_content"
        >
            <form
                id="mx_PsstTopicEditorDialog_content"
                className="mx_Dialog_content"
                onSubmit={(ev) => {
                    ev.preventDefault();
                    void save();
                }}
            >
                <Field
                    label={_t("psst_rooms|topics_editor_placeholder")}
                    value={title}
                    maxLength={PSST_TOPIC_MAX_TITLE_LENGTH * 2}
                    autoFocus
                    onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setTitle(ev.target.value)}
                />
                <p className="mx_PsstHint">
                    {isRename
                        ? _t("psst_rooms|topics_editor_rename_footer")
                        : _t("psst_rooms|topics_editor_create_footer")}
                </p>
                {error && <div className="mx_PsstError">{error}</div>}
            </form>
            <DialogButtons
                primaryButton={isRename ? _t("action|save") : _t("psst_rooms|topics_editor_create")}
                primaryDisabled={!normalized || busy}
                onPrimaryButtonClick={() => void save()}
                onCancel={() => onFinished(false)}
            />
        </BaseDialog>
    );
}
