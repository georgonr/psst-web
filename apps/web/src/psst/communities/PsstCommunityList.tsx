/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useEffect, useState } from "react";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { _t } from "../../languageHandler";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import RoomAvatar from "../../components/views/avatars/RoomAvatar";
import SpaceCreateMenu from "../../components/views/spaces/SpaceCreateMenu";
import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import { UPDATE_HOME_BEHAVIOUR, UPDATE_TOP_LEVEL_SPACES } from "../../stores/spaces";
import RoomListStoreV3, { LISTS_UPDATE_EVENT } from "../../stores/room-list-v3/RoomListStoreV3";

/** The joined communities (spaces), by name. */
export function joinedCommunities(client: MatrixClient): Room[] {
    return client
        .getVisibleRooms()
        .filter((r) => r.isSpaceRoom() && r.getMyMembership() === KnownMembership.Join)
        .sort((a, b) => a.name.localeCompare(b.name));
}

/** The unread sum of a community's rooms (Element's aggregated space notification state). */
export function communityUnreadCount(spaceId: string): number {
    return SDKContextClass.instance.spaceStore.getNotificationState(spaceId).count;
}

/** Re-renders on room list updates (unread counts, joins) and space changes. */
export function useCommunitiesVersion(): number {
    const [version, setVersion] = useState(0);
    useEffect(() => {
        const bump = (): void => setVersion((v) => v + 1);
        RoomListStoreV3.instance.on(LISTS_UPDATE_EVENT, bump);
        SDKContextClass.instance.spaceStore.on(UPDATE_TOP_LEVEL_SPACES, bump);
        SDKContextClass.instance.spaceStore.on(UPDATE_HOME_BEHAVIOUR, bump);
        return () => {
            RoomListStoreV3.instance.off(LISTS_UPDATE_EVENT, bump);
            SDKContextClass.instance.spaceStore.off(UPDATE_TOP_LEVEL_SPACES, bump);
            SDKContextClass.instance.spaceStore.off(UPDATE_HOME_BEHAVIOUR, bump);
        };
    }, []);
    return version;
}

/**
 * PSST (R-2701, part A): the "Komunity / Communities" tab of the chat list — the joined communities (icon, name,
 * unread sum of their rooms); a tap opens the community screen. The space rooms themselves never show as chats.
 */
export function PsstCommunityList(): JSX.Element {
    const client = useMatrixClientContext();
    useCommunitiesVersion();
    const [creating, setCreating] = useState(false);
    const communities = joinedCommunities(client);

    return (
        <div className="mx_PsstCommunityList" data-testid="psst-community-list">
            {communities.length === 0 && (
                <p className="mx_PsstCommunityList_empty">{_t("psst_communities|communities_empty")}</p>
            )}
            {communities.map((space) => {
                const unread = communityUnreadCount(space.roomId);
                return (
                    <AccessibleButton
                        key={space.roomId}
                        className="mx_PsstCommunityList_item"
                        onClick={() =>
                            dis.dispatch<ViewRoomPayload>({
                                action: Action.ViewRoom,
                                room_id: space.roomId,
                                metricsTrigger: "RoomList",
                            })
                        }
                    >
                        <RoomAvatar room={space} size="32px" type="square" />
                        <span className="mx_PsstCommunityList_name">{space.name}</span>
                        {unread > 0 && <span className="mx_PsstTab_count">{unread}</span>}
                    </AccessibleButton>
                );
            })}
            <AccessibleButton
                kind="primary_outline"
                className="mx_PsstCommunityList_create"
                onClick={() => setCreating(true)}
            >
                {_t("psst_communities|create")}
            </AccessibleButton>
            {creating && <SpaceCreateMenu onFinished={() => setCreating(false)} />}
        </div>
    );
}
