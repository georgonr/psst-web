/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";

import { _t } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import DialogButtons from "../../components/views/elements/DialogButtons";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import Modal from "../../Modal";
import { useEventEmitterState } from "../../hooks/useEventEmitter";
import {
    deleteFolder,
    emptyFolder,
    folderTitle,
    moveFolder,
    newFolderId,
    PSST_FOLDERS_MAX,
    type PsstFolder,
    type PsstFolderSet,
    upsertFolder,
} from "./folders";
import { PSST_ORGANIZE_UPDATE, PsstOrganizeStore } from "./PsstOrganizeStore";
import { PsstFolderEditorDialog } from "./PsstFolderEditorDialog";

/** Telegram-like suggestions offered while they don't exist yet (by name). */
export function folderSuggestions(existing: PsstFolder[]): PsstFolder[] {
    const all: PsstFolder[] = [
        {
            ...emptyFolder("suggested.unread"),
            name: _t("psst_organize|folder_suggest_unread"),
            includeDirect: true,
            includeGroups: true,
            includeChannels: true,
            excludeRead: true,
        },
        { ...emptyFolder("suggested.direct"), name: _t("psst_organize|folder_suggest_direct"), includeDirect: true },
        { ...emptyFolder("suggested.groups"), name: _t("psst_organize|folder_suggest_groups"), includeGroups: true },
        {
            ...emptyFolder("suggested.channels"),
            name: _t("psst_organize|folder_suggest_channels"),
            includeChannels: true,
        },
    ];
    const names = new Set(existing.map((f) => f.name.toLowerCase()));
    return all.filter((f) => !names.has(f.name.toLowerCase()));
}

interface Props {
    rooms: Room[];
    onFinished: () => void;
}

/** PSST (R-2612, L2-11): "Edit folders" — order, edit, delete, create, suggestions. */
export function PsstFoldersDialog({ rooms, onFinished }: Props): JSX.Element {
    const store = PsstOrganizeStore.instance;
    const set = useEventEmitterState(store, PSST_ORGANIZE_UPDATE, () => store.folderSet);
    const [error, setError] = useState<string | null>(null);
    const readOnly = store.isReadOnly;

    const commit = async (next: PsstFolderSet): Promise<void> => {
        setError(null);
        if (!(await store.saveFolderSet(next))) setError(_t("psst_organize|folders_save_failed"));
    };

    const edit = (folder?: PsstFolder): void => {
        const { finished } = Modal.createDialog(PsstFolderEditorDialog, { folder, rooms });
        void finished.then(([saved]) => {
            if (saved) void commit(upsertFolder(store.folderSet, saved));
        });
    };

    return (
        <BaseDialog
            className="mx_PsstFoldersDialog"
            title={_t("psst_organize|folders_edit")}
            onFinished={onFinished}
            contentId="mx_PsstFoldersDialog_content"
        >
            <div className="mx_Dialog_content" id="mx_PsstFoldersDialog_content">
                {readOnly && <p className="mx_PsstError">{_t("psst_organize|folders_read_only")}</p>}
                <h4>{_t("psst_organize|folders_my")}</h4>
                <ul className="mx_PsstFoldersDialog_list">
                    {set.folders.map((folder, index) => (
                        <li key={folder.id}>
                            <span className="mx_PsstFoldersDialog_title">{folderTitle(folder)}</span>
                            <span className="mx_PsstHint">
                                {_t("psst_organize|folder_chat_count", { count: store.chatCount(folder) })}
                            </span>
                            <AccessibleButton
                                kind="link_inline"
                                disabled={readOnly || index === 0}
                                onClick={() => void commit(moveFolder(set, index, -1))}
                                aria-label={_t("psst_organize|move_up")}
                                title={_t("psst_organize|move_up")}
                            >
                                ↑
                            </AccessibleButton>
                            <AccessibleButton
                                kind="link_inline"
                                disabled={readOnly || index === set.folders.length - 1}
                                onClick={() => void commit(moveFolder(set, index, 1))}
                                aria-label={_t("psst_organize|move_down")}
                                title={_t("psst_organize|move_down")}
                            >
                                ↓
                            </AccessibleButton>
                            <AccessibleButton kind="link_inline" disabled={readOnly} onClick={() => edit(folder)}>
                                {_t("action|edit")}
                            </AccessibleButton>
                            <AccessibleButton
                                kind="danger_inline"
                                disabled={readOnly}
                                onClick={() => void commit(deleteFolder(set, folder.id))}
                            >
                                {_t("action|delete")}
                            </AccessibleButton>
                        </li>
                    ))}
                </ul>
                {!readOnly && set.folders.length < PSST_FOLDERS_MAX && (
                    <AccessibleButton kind="primary_outline" onClick={() => edit()}>
                        {_t("psst_organize|folders_create")}
                    </AccessibleButton>
                )}
                {!readOnly && folderSuggestions(set.folders).length > 0 && (
                    <>
                        <h4>{_t("psst_organize|folders_suggested")}</h4>
                        <ul className="mx_PsstFoldersDialog_list">
                            {folderSuggestions(set.folders).map((suggestion) => (
                                <li key={suggestion.id}>
                                    <span className="mx_PsstFoldersDialog_title">{suggestion.name}</span>
                                    <AccessibleButton
                                        kind="link_inline"
                                        onClick={() =>
                                            void commit(upsertFolder(set, { ...suggestion, id: newFolderId() }))
                                        }
                                    >
                                        {_t("psst_organize|folders_add")}
                                    </AccessibleButton>
                                </li>
                            ))}
                        </ul>
                    </>
                )}
                <p className="mx_PsstHint">{_t("psst_organize|folders_footer")}</p>
                {error && <p className="mx_PsstError">{error}</p>}
            </div>
            <DialogButtons primaryButton={_t("action|done")} hasCancel={false} onPrimaryButtonClick={onFinished} />
        </BaseDialog>
    );
}
