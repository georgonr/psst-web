/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, F): "Vysielačka / Walkie-talkie" in the room settings of a group or channel. Admins (power level ≥ 50)
 * turn it on (the PTT room is created, or the earlier one reused) or off (the PTT room stays).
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
import { activePttRoomIdOf, canChangePtt, canHavePtt, setPttEnabled } from "./pttRooms";

export function PsstPttSettings({ room }: { room: Room }): JSX.Element | null {
    // PSST (R-2701-UX, A5): now in the Voice & Video tab, which may render without the client context
    const contextClient = useMatrixClientContext();
    const client = contextClient ?? room.client;
    const { enabled, mayChange } = useRoomState(room, () => ({
        enabled: activePttRoomIdOf(room) !== null,
        mayChange: canChangePtt(room, client),
    }));
    const [busy, setBusy] = useState(false);
    if (!canHavePtt(room)) return null;

    const onChange = async (ev: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
        const value = ev.target.checked;
        setBusy(true);
        try {
            await setPttEnabled(client, room, value);
        } catch (e) {
            logger.error("psst: changing the walkie-talkie failed", e);
            Modal.createDialog(ErrorDialog, { title: _t("common|error"), description: _t("psst_ptt|settings_failed") });
        } finally {
            setBusy(false);
        }
    };

    return (
        <SettingsFieldset legend={_t("psst_ptt|title")}>
            <SettingsToggleInput
                name="psst-ptt"
                checked={enabled}
                onChange={(ev) => void onChange(ev)}
                disabled={busy || !mayChange}
                label={_t("psst_ptt|settings_toggle")}
                helpMessage={_t("psst_ptt|settings_explanation")}
            />
            {!mayChange && <Caption>{_t("psst_ptt|settings_admins_only")}</Caption>}
        </SettingsFieldset>
    );
}
