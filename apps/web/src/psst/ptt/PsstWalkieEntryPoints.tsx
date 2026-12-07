/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A4, A5): the ways into a walkie-talkie from the rest of the app —
 *  - the room header icon: on → the walkie room screen; off and I am an admin (PL ≥ 50) → the enable sheet; off and not
 *    an admin → no icon. In direct chats only when it is on (there the profile button is the entry);
 *  - „Vysielačka“ in a contact's profile: the existing 1:1 walkie-talkie (reuse rule) or a new one.
 */

import React, { type JSX, useState } from "react";
import { type Room, type RoomMember, type User } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { IconButton, Tooltip } from "@vector-im/compound-web";

import { _t } from "../../languageHandler";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import { useRoomState } from "../../hooks/useRoomState";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import DialogButtons from "../../components/views/elements/DialogButtons";
import Modal from "../../Modal";
import ErrorDialog from "../../components/views/dialogs/ErrorDialog";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import DMRoomMap from "../../utils/DMRoomMap";
import { PsstHelpMoreLink } from "../help/PsstHelp";
import { activePttRoomIdOf, canChangePtt, canHavePtt, setPttEnabled } from "./pttRooms";
import { PsstWalkieIcon } from "./PsstWalkieIcon";
import { viewWalkie } from "./walkieNav";
import { createWalkie } from "./walkieRooms";

/** The admin sheet: a short explanation and „Zapnúť vysielačku“; on success the walkie room screen opens. */
export function PsstWalkieEnableDialog({ room, onFinished }: { room: Room; onFinished: () => void }): JSX.Element {
    const client = MatrixClientPeg.safeGet();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const onEnable = async (): Promise<void> => {
        setBusy(true);
        setError(false);
        try {
            await setPttEnabled(client, room, true);
            onFinished();
            viewWalkie(room.roomId);
        } catch (e) {
            logger.warn("psst walkie: turning it on failed", e);
            setBusy(false);
            setError(true);
        }
    };
    return (
        <BaseDialog
            className="mx_PsstWalkieEnableDialog"
            title={_t("psst_ptt|title")}
            onFinished={onFinished}
            contentId="mx_PsstWalkieEnableDialog_content"
        >
            <div className="mx_Dialog_content" id="mx_PsstWalkieEnableDialog_content">
                <p>{_t("psst_ptt|enable_explanation")}</p>
                <p className="mx_PsstHint">{_t("psst_ptt|empty")}</p>
                <PsstHelpMoreLink topic="walkie-talkie" />
                {error && <p className="mx_PsstError">{_t("psst_ptt|settings_failed")}</p>}
            </div>
            <DialogButtons
                primaryButton={busy ? _t("psst_ptt|setup_pending") : _t("psst_ptt|enable")}
                primaryDisabled={busy}
                onPrimaryButtonClick={() => void onEnable()}
                onCancel={onFinished}
            />
        </BaseDialog>
    );
}

export function PsstWalkieHeaderButton({ room }: { room: Room }): JSX.Element | null {
    const client = useMatrixClientContext();
    const { enabled, available, mayEnable } = useRoomState(room, () => ({
        enabled: activePttRoomIdOf(room) !== null,
        available: canHavePtt(room),
        mayEnable: canChangePtt(room, client),
    }));
    const isDirect = !!DMRoomMap.shared()?.getUserIdForRoomId(room.roomId);
    if (!available) return null;
    if (!enabled && (!mayEnable || isDirect)) return null;
    const label = enabled ? _t("psst_ptt|title") : _t("psst_ptt|enable");
    return (
        <Tooltip label={label} caption={enabled ? undefined : _t("psst_ptt|enable_explanation")}>
            <IconButton
                onClick={(ev) => {
                    ev.stopPropagation();
                    if (enabled) viewWalkie(room.roomId);
                    else Modal.createDialog(PsstWalkieEnableDialog, { room });
                }}
                aria-label={label}
                data-testid="psst-walkie-header-button"
            >
                <PsstWalkieIcon />
            </IconButton>
        </Tooltip>
    );
}

/** „Vysielačka“ in a contact's profile (not for myself). */
export function PsstWalkieProfileButton({ member }: { member: RoomMember | User }): JSX.Element | null {
    const client = useMatrixClientContext();
    const [busy, setBusy] = useState(false);
    if (member.userId === client.getUserId()) return null;
    const onClick = async (): Promise<void> => {
        setBusy(true);
        try {
            const result = await createWalkie(client, { kind: "direct", userId: member.userId });
            viewWalkie(result.roomId);
        } catch (e) {
            logger.warn("psst walkie: opening the 1:1 walkie-talkie failed", e);
            Modal.createDialog(ErrorDialog, { title: _t("common|error"), description: _t("psst_ptt|create_failed") });
        } finally {
            setBusy(false);
        }
    };
    return (
        <AccessibleButton
            kind="primary_outline"
            className="mx_PsstWalkieProfileButton"
            disabled={busy}
            onClick={() => void onClick()}
            data-testid="psst-walkie-profile-button"
        >
            <PsstWalkieIcon />
            {busy ? _t("psst_ptt|creating") : _t("psst_ptt|title")}
        </AccessibleButton>
    );
}
