/*
Copyright 2019-2025 New Vector Ltd.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type ContextType } from "react";
import { JoinRule, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { _t } from "../../../../../languageHandler";
import RoomProfileSettings from "../../../room_settings/RoomProfileSettings";
import AccessibleButton, { type ButtonEvent } from "../../../elements/AccessibleButton";
import dis from "../../../../../dispatcher/dispatcher";
import MatrixClientContext from "../../../../../contexts/MatrixClientContext";
import AliasSettings from "../../../room_settings/AliasSettings";
import PosthogTrackers from "../../../../../PosthogTrackers";
import { SettingsSubsection } from "../../shared/SettingsSubsection";
import SettingsTab from "../SettingsTab";
import { SettingsSection } from "../../shared/SettingsSection";
import { MediaPreviewAccountSettings } from "../user/MediaPreviewAccountSettings";
import { openClearHistoryDialog } from "../../../../../psst/history/ClearHistoryDialog";
import { PsstWelcomeSettings } from "../../../../../psst/rooms/PsstWelcome";
import DMRoomMap from "../../../../../utils/DMRoomMap";

interface IProps {
    room: Room;
}

interface IState {
    isRoomPublished: boolean;
}

export default class GeneralRoomSettingsTab extends React.Component<IProps, IState> {
    public static contextType = MatrixClientContext;
    declare public context: ContextType<typeof MatrixClientContext>;

    public constructor(props: IProps) {
        super(props);

        this.state = {
            isRoomPublished: false, // loaded async
        };
    }

    private onLeaveClick = (ev: ButtonEvent): void => {
        dis.dispatch({
            action: "leave_room",
            room_id: this.props.room.roomId,
        });

        PosthogTrackers.trackInteraction("WebRoomSettingsLeaveButton", ev);
    };

    public render(): React.ReactNode {
        const client = this.context;
        const room = this.props.room;

        const canSetAliases = true; // Previously, we arbitrarily only allowed admins to do this
        const canSetCanonical = room.currentState.mayClientSendStateEvent("m.room.canonical_alias", client);
        const canonicalAliasEv = room.currentState.getStateEvents("m.room.canonical_alias", "") ?? undefined;

        let leaveSection;
        if (room.getMyMembership() === KnownMembership.Join) {
            leaveSection = (
                <>
                    {/* PSST (R-2612, L2-18): clear the history but keep the chat; leaving stays separate */}
                    <SettingsSubsection
                        heading={_t("psst_history|action")}
                        description={_t("psst_history|room_details_footer")}
                    >
                        <AccessibleButton kind="primary_outline" onClick={() => openClearHistoryDialog(room)}>
                            {_t("psst_history|action")}
                        </AccessibleButton>
                    </SettingsSubsection>
                    <SettingsSubsection
                        heading={_t("action|leave_room")}
                        description={
                            room.getJoinRule() !== JoinRule.Public ? _t("psst_history|leave_warning") : undefined
                        }
                    >
                        <AccessibleButton kind="danger" onClick={this.onLeaveClick}>
                            {_t("action|leave_room")}
                        </AccessibleButton>
                    </SettingsSubsection>
                </>
            );
        }

        return (
            <SettingsTab data-testid="General">
                <SettingsSection heading={_t("common|general")}>
                    <RoomProfileSettings roomId={room.roomId} />
                    {/* PSST (R-2701, B1): the welcome message of a group or channel (not for direct chats) */}
                    {!DMRoomMap.shared()?.getUserIdForRoomId(room.roomId) && <PsstWelcomeSettings room={room} />}
                </SettingsSection>

                <SettingsSection heading={_t("room_settings|general|aliases_section")}>
                    <AliasSettings
                        roomId={room.roomId}
                        canSetCanonicalAlias={canSetCanonical}
                        canSetAliases={canSetAliases}
                        canonicalAliasEvent={canonicalAliasEv}
                    />
                </SettingsSection>

                <SettingsSection heading={_t("room_settings|general|other_section")}>
                    <SettingsSubsection heading={_t("common|moderation_and_safety")} legacy={false}>
                        <MediaPreviewAccountSettings roomId={room.roomId} />
                    </SettingsSubsection>
                    {leaveSection}
                </SettingsSection>
            </SettingsTab>
        );
    }
}
