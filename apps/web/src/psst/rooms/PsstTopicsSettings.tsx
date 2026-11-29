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
import Modal from "../../Modal";
import ErrorDialog from "../../components/views/dialogs/ErrorDialog";
import { canManageTopics, sendTopicsState, topicsStateOfRoom } from "./topicEvents";
import { channelStateOfRoom } from "./channelEvents";

/** PSST (R-2612, L2-04): "Show topics as tabs" — only admins (who may send the state) can change it. */
export function PsstTopicsSettings({ room }: { room: Room }): JSX.Element | null {
    const client = useMatrixClientContext();
    const { state, mayChange, isChannel } = useRoomState(room, () => ({
        state: topicsStateOfRoom(room),
        mayChange: canManageTopics(room, client),
        isChannel: channelStateOfRoom(room) !== null,
    }));
    const [busy, setBusy] = useState(false);
    // Topics belong to groups; a channel's members can't write anyway and a DM has no use for them.
    if (isChannel || (!state.enabled && !mayChange)) return null;

    const onChange = async (ev: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
        const enabled = ev.target.checked;
        setBusy(true);
        try {
            await sendTopicsState(client, room.roomId, { ...topicsStateOfRoom(room), enabled });
        } catch (e) {
            logger.error("psst: changing topics failed", e);
            Modal.createDialog(ErrorDialog, { title: _t("common|error"), description: _t("psst_rooms|topics_failed") });
        } finally {
            setBusy(false);
        }
    };

    return (
        <SettingsFieldset legend={_t("psst_rooms|topics_title")}>
            <SettingsToggleInput
                name="psst-topics"
                checked={state.enabled}
                onChange={(ev) => void onChange(ev)}
                disabled={busy || !mayChange}
                label={_t("psst_rooms|topics_settings_toggle")}
                helpMessage={_t("psst_rooms|topics_settings_footer")}
            />
        </SettingsFieldset>
    );
}
