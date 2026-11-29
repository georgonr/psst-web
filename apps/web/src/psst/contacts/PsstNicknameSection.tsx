/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useEffect, useState } from "react";
import { type RoomMember, type User } from "matrix-js-sdk/src/matrix";

import { _t } from "../../languageHandler";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import Modal from "../../Modal";
import TextInputDialog from "../../components/views/dialogs/TextInputDialog";
import SdkConfig from "../../SdkConfig";
import { PsstNicknameStore, NICKNAMES_CHANGED, type NicknameSyncStatus } from "./nicknameStore";
import { psstNicknameSync } from "./psstContacts";
import { isNicknameTooLong, PSST_NICKNAME_MAX_LENGTH } from "./nicknames";

export function useNickname(userId: string | undefined): string | null {
    const store = PsstNicknameStore.instance;
    const [name, setName] = useState(() => store.nickname(userId));
    useEffect(() => {
        const update = (): void => setName(store.nickname(userId));
        update();
        store.on(NICKNAMES_CHANGED, update);
        return () => {
            store.off(NICKNAMES_CHANGED, update);
        };
    }, [store, userId]);
    return name;
}

function useStatus(): NicknameSyncStatus {
    const store = PsstNicknameStore.instance;
    const [status, setStatus] = useState(store.status);
    useEffect(() => {
        const update = (): void => setStatus(store.status);
        store.on(NICKNAMES_CHANGED, update);
        return () => {
            store.off(NICKNAMES_CHANGED, update);
        };
    }, [store]);
    return status;
}

function statusText(status: NicknameSyncStatus): string | null {
    const brand = SdkConfig.get().brand;
    switch (status) {
        case "syncing":
            return _t("psst_contacts|status_syncing");
        case "pending":
            return _t("psst_contacts|status_pending", { brand });
        case "waitingForKeys":
            return _t("psst_contacts|status_waiting_for_keys", { brand });
        case "failed":
            return _t("psst_contacts|status_failed", { brand });
        default:
            return null;
    }
}

/** PSST (R-2612, L2-19): "Custom name" in the profile panel of another person. */
export function PsstNicknameSection({ member }: { member: RoomMember | User }): JSX.Element {
    const nickname = useNickname(member.userId);
    const status = useStatus();
    const original = (member as RoomMember).rawDisplayName ?? (member as User).rawDisplayName ?? null;

    const onEdit = (): void => {
        // Modal.createDialog replaces a caller's onFinished, so the result is read from `finished`.
        const { finished } = Modal.createDialog(TextInputDialog, {
            title: _t("psst_contacts|edit_name"),
            description: <p>{_t("psst_contacts|editor_hint")}</p>,
            value: nickname ?? "",
            placeholder: _t("psst_contacts|editor_placeholder"),
            button: _t("psst_contacts|editor_save"),
            busyMessage: "psst_contacts|status_syncing",
            focus: true,
            hasCancel: true,
            validator: async ({ value }) =>
                value && isNicknameTooLong(value)
                    ? {
                          valid: false,
                          feedback: _t("psst_contacts|too_long", { max: PSST_NICKNAME_MAX_LENGTH }),
                      }
                    : { valid: true },
        });
        void finished.then(([ok, text]) => {
            if (ok) void psstNicknameSync?.setNickname(member.userId, typeof text === "string" && text ? text : null);
        });
    };
    const onRestore = (): void => {
        void psstNicknameSync?.setNickname(member.userId, null);
    };

    const statusLine = statusText(status);
    return (
        <div className="mx_UserInfo_container psst_NicknameSection">
            <h2>{_t("psst_contacts|section_title")}</h2>
            <dl className="psst_NicknameSection_list">
                <dt>{_t("psst_contacts|custom_name")}</dt>
                <dd>{nickname ?? _t("psst_contacts|original_name_none")}</dd>
                <dt>{_t("psst_contacts|original_name")}</dt>
                <dd>{original || _t("psst_contacts|original_name_none")}</dd>
                <dt>{_t("psst_contacts|user_id")}</dt>
                <dd>{member.userId}</dd>
            </dl>
            <div className="psst_NicknameSection_buttons">
                <AccessibleButton kind="primary_outline" onClick={onEdit} disabled={!psstNicknameSync}>
                    {_t("psst_contacts|edit_name")}
                </AccessibleButton>
                {nickname !== null && (
                    <AccessibleButton kind="danger_outline" onClick={onRestore} disabled={!psstNicknameSync}>
                        {_t("psst_contacts|restore_name")}
                    </AccessibleButton>
                )}
            </div>
            <p className="psst_hint">{_t("psst_contacts|section_footer")}</p>
            {statusLine && <p className="psst_hint">{statusLine}</p>}
        </div>
    );
}
