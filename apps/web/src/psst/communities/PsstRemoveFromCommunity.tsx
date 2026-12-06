/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type Room, type RoomMember } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { MenuItem } from "@vector-im/compound-web";
import LeaveIcon from "@vector-im/compound-design-tokens/assets/web/icons/leave";

import { _t } from "../../languageHandler";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import Modal from "../../Modal";
import QuestionDialog from "../../components/views/dialogs/QuestionDialog";
import ErrorDialog from "../../components/views/dialogs/ErrorDialog";
import { removeFromCommunity, roomLabel } from "./communityEvents";
import { showPartialResult } from "./communityDialogs";

interface Props {
    space: Room;
    member: RoomMember;
    isUpdating: boolean;
    startUpdating(this: void): void;
    stopUpdating(this: void): void;
}

/**
 * PSST (R-2701, part A): "Odstrániť z komunity / Remove from community" in the member info of a community — kicks the
 * member (reason "Odstránený z komunity") from every community room where they are joined, invited or knocking and the
 * actor can kick, then from the space, and lists the rooms where it failed.
 */
export function PsstRemoveFromCommunityButton({
    space,
    member,
    isUpdating,
    startUpdating,
    stopUpdating,
}: Props): JSX.Element {
    const onSelect = async (): Promise<void> => {
        const { finished } = Modal.createDialog(QuestionDialog, {
            title: _t("psst_communities|remove_member"),
            description: _t("psst_communities|remove_confirm", { name: member.name || member.userId }),
            button: _t("psst_communities|remove_member"),
            danger: true,
        });
        const [confirmed] = await finished;
        if (!confirmed) return;
        const client = MatrixClientPeg.safeGet();
        startUpdating();
        try {
            const result = await removeFromCommunity(
                client,
                space,
                member.userId,
                _t("psst_communities|remove_reason"),
            );
            showPartialResult(result.failed, (id) => roomLabel(client, id), "remove");
        } catch (e) {
            logger.warn("psst: removing from the community failed", e);
            Modal.createDialog(ErrorDialog, { title: _t("common|error"), description: String(e) });
        } finally {
            stopUpdating();
        }
    };

    return (
        <MenuItem
            role="button"
            onSelect={(ev) => {
                ev.preventDefault();
                void onSelect();
            }}
            disabled={isUpdating}
            label={_t("psst_communities|remove_member")}
            kind="critical"
            Icon={LeaveIcon}
            data-testid="psst-remove-from-community"
        />
    );
}
