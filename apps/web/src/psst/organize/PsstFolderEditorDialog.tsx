/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useMemo, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";

import { _t } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import DialogButtons from "../../components/views/elements/DialogButtons";
import Field from "../../components/views/elements/Field";
import StyledCheckbox from "../../components/views/elements/StyledCheckbox";
import { graphemes } from "../psstText";
import {
    emptyFolder,
    finalizedFolder,
    folderContains,
    folderHasInclusionRule,
    isFolderValid,
    type PsstFolder,
    toggleExcluded,
    toggleIncluded,
} from "./folders";
import { PsstOrganizeStore } from "./PsstOrganizeStore";

interface Props {
    /** The folder to edit, undefined for a new one. */
    folder?: PsstFolder;
    rooms: Room[];
    onFinished: (folder?: PsstFolder) => void;
}

type ChatRule = "none" | "include" | "exclude";

/** PSST (R-2612, L2-11): the folder editor — name, emoji, included / excluded chat types and chats. */
export function PsstFolderEditorDialog({ folder, rooms, onFinished }: Props): JSX.Element {
    const store = PsstOrganizeStore.instance;
    const [draft, setDraft] = useState<PsstFolder>(folder ?? emptyFolder());
    const [query, setQuery] = useState("");
    const isNew = !folder;

    const sortedRooms = useMemo(
        () => [...rooms].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
        [rooms],
    );
    const matching = sortedRooms.filter((r) => folderContains(draft, store.chatInfo(r))).length;
    const shownRooms = query
        ? sortedRooms.filter((r) => r.name.toLowerCase().includes(query.toLowerCase()))
        : sortedRooms;

    const validation = !draft.name.trim()
        ? _t("psst_organize|editor_need_name")
        : !folderHasInclusionRule(draft)
          ? _t("psst_organize|editor_need_rule")
          : null;

    const ruleOf = (roomId: string): ChatRule =>
        draft.includedRoomIds.includes(roomId)
            ? "include"
            : draft.excludedRoomIds.includes(roomId)
              ? "exclude"
              : "none";
    const setRule = (roomId: string, rule: ChatRule): void => {
        let next = draft;
        const current = ruleOf(roomId);
        if (current === rule) return;
        if (current === "include") next = toggleIncluded(next, roomId);
        if (current === "exclude") next = toggleExcluded(next, roomId);
        if (rule === "include") next = toggleIncluded(next, roomId);
        if (rule === "exclude") next = toggleExcluded(next, roomId);
        setDraft(next);
    };

    const flag = (key: keyof PsstFolder, label: string): JSX.Element => (
        <StyledCheckbox
            checked={draft[key] === true}
            onChange={(ev) => setDraft({ ...draft, [key]: ev.target.checked })}
        >
            {label}
        </StyledCheckbox>
    );

    return (
        <BaseDialog
            className="mx_PsstFolderEditorDialog"
            title={isNew ? _t("psst_organize|editor_new") : _t("psst_organize|editor_edit")}
            onFinished={() => onFinished()}
            contentId="mx_PsstFolderEditorDialog_content"
        >
            <div className="mx_Dialog_content" id="mx_PsstFolderEditorDialog_content">
                <div className="mx_PsstFolderEditorDialog_name">
                    <Field
                        className="mx_PsstFolderEditorDialog_emoji"
                        label={_t("psst_organize|editor_emoji")}
                        value={draft.emoji ?? ""}
                        onChange={(ev: React.ChangeEvent<HTMLInputElement>) =>
                            setDraft({ ...draft, emoji: ev.target.value || undefined })
                        }
                    />
                    <Field
                        label={_t("psst_organize|editor_name_header")}
                        placeholder={_t("psst_organize|editor_name")}
                        value={draft.name}
                        autoFocus
                        maxLength={64}
                        onChange={(ev: React.ChangeEvent<HTMLInputElement>) =>
                            setDraft({ ...draft, name: ev.target.value })
                        }
                    />
                </div>
                <h4>{_t("psst_organize|editor_include")}</h4>
                {flag("includeDirect", _t("psst_organize|rule_direct"))}
                {flag("includeGroups", _t("psst_organize|rule_groups"))}
                {flag("includeChannels", _t("psst_organize|rule_channels"))}
                <h4>{_t("psst_organize|editor_exclude")}</h4>
                {flag("excludeRead", _t("psst_organize|rule_exclude_read"))}
                {flag("excludeMuted", _t("psst_organize|rule_exclude_muted"))}
                <h4>{_t("psst_organize|rule_include_chats")}</h4>
                <Field
                    label={_t("action|search")}
                    value={query}
                    onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setQuery(ev.target.value)}
                />
                <ul className="mx_PsstFolderEditorDialog_chats">
                    {shownRooms.map((room) => (
                        <li key={room.roomId}>
                            <span className="mx_PsstFolderEditorDialog_chatName">{room.name}</span>
                            <select
                                value={ruleOf(room.roomId)}
                                aria-label={room.name}
                                onChange={(ev) => setRule(room.roomId, ev.target.value as ChatRule)}
                            >
                                <option value="none">—</option>
                                <option value="include">{_t("psst_organize|rule_include_one")}</option>
                                <option value="exclude">{_t("psst_organize|rule_exclude_one")}</option>
                            </select>
                        </li>
                    ))}
                </ul>
                <p className="mx_PsstHint">{_t("psst_organize|editor_preview", { count: matching })}</p>
                {validation && <p className="mx_PsstError">{validation}</p>}
            </div>
            <DialogButtons
                primaryButton={_t("action|save")}
                primaryDisabled={!isFolderValid(draft)}
                onPrimaryButtonClick={() => onFinished(finalizedFolder(draft, (t) => graphemes(t)[0] ?? ""))}
                onCancel={() => onFinished()}
            />
        </BaseDialog>
    );
}
