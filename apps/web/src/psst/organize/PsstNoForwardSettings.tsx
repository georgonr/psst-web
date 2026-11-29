/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { SettingsToggleInput } from "@vector-im/compound-web";

import { _t } from "../../languageHandler";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import { useRoomState } from "../../hooks/useRoomState";
import SettingsFieldset from "../../components/views/settings/SettingsFieldset";
import { Caption } from "../../components/views/typography/Caption";
import Modal from "../../Modal";
import ErrorDialog from "../../components/views/dialogs/ErrorDialog";
import { canChangeNoForward, isNoForwardEnabledInState, setNoForward } from "./noForward";

/**
 * PSST (R-2612, L2-12): "No forwarding or saving" of a chat, next to disappearing messages and screen protection.
 * Only members who may send the state event (admins by default) can change it.
 */
export function PsstNoForwardSettings({ room }: { room: Room }): JSX.Element {
    const client = useMatrixClientContext();
    const { enabled, mayChange } = useRoomState(room, (state) => ({
        enabled: isNoForwardEnabledInState(state),
        mayChange: canChangeNoForward(room, client),
    }));
    const [busy, setBusy] = useState(false);

    const onChange = async (ev: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
        const value = ev.target.checked;
        setBusy(true);
        try {
            await setNoForward(client, room.roomId, value);
        } catch (e) {
            logger.error("psst: changing no-forwarding failed", e);
            Modal.createDialog(ErrorDialog, {
                title: _t("common|error"),
                description: _t("psst_organize|nf_failed"),
            });
        } finally {
            setBusy(false);
        }
    };

    return (
        <SettingsFieldset legend={_t("psst_organize|nf_title")}>
            <SettingsToggleInput
                name="psst-no-forward"
                checked={enabled}
                onChange={(ev) => void onChange(ev)}
                disabled={busy || !mayChange}
                label={_t("psst_organize|nf_title")}
                helpMessage={_t("psst_organize|nf_explanation")}
            />
            {!mayChange && <Caption>{_t("psst_organize|nf_admins_only")}</Caption>}
        </SettingsFieldset>
    );
}

/** The line in the message menu of a no-forward chat. */
export function PsstNoForwardMenuNotice(): JSX.Element {
    return (
        <div className="mx_PsstNoForwardMenuNotice" role="note">
            {_t("psst_organize|nf_menu_notice")}
        </div>
    );
}
