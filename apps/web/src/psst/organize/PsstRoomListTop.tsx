/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useCallback, useEffect, useState } from "react";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";
import { FolderIcon, SaveIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../languageHandler";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import Modal from "../../Modal";
import ErrorDialog from "../../components/views/dialogs/ErrorDialog";
import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import RoomListStoreV3, { LISTS_UPDATE_EVENT } from "../../stores/room-list-v3/RoomListStoreV3";
import { folderTitle } from "./folders";
import { PSST_ORGANIZE_UPDATE, PsstOrganizeStore } from "./PsstOrganizeStore";
import { PsstFoldersDialog } from "./PsstFoldersDialog";
import { PsstChannelCreateDialog } from "../rooms/PsstChannelCreateDialog";
import { communityUnreadCount, joinedCommunities, useCommunitiesVersion } from "../communities/PsstCommunityList";

/** Re-renders on folder / saved changes and on room list updates (unread counts). */
function useOrganizeVersion(): number {
    const [version, setVersion] = useState(0);
    useEffect(() => {
        const bump = (): void => setVersion((v) => v + 1);
        PsstOrganizeStore.instance.on(PSST_ORGANIZE_UPDATE, bump);
        RoomListStoreV3.instance.on(LISTS_UPDATE_EVENT, bump);
        return () => {
            PsstOrganizeStore.instance.off(PSST_ORGANIZE_UPDATE, bump);
            RoomListStoreV3.instance.off(LISTS_UPDATE_EVENT, bump);
        };
    }, []);
    return version;
}

/**
 * PSST (R-2612): above the room list filters — the Saved row while the Saved room doesn't exist yet (L2-10; once it
 * exists it is pinned at the top of the list), the folder tabs "All" + folders (L2-11), "Edit folders" and
 * "New channel" (L2-02).
 */
export function PsstRoomListTop({ inCommunity = false }: { inCommunity?: boolean }): JSX.Element {
    const client = useMatrixClientContext();
    useOrganizeVersion();
    useCommunitiesVersion();
    const store = PsstOrganizeStore.instance;
    const [creatingSaved, setCreatingSaved] = useState(false);

    const joinedRooms = useCallback(
        () => client.getVisibleRooms().filter((r) => r.getMyMembership() === KnownMembership.Join && !r.isSpaceRoom()),
        [client],
    );

    const openSaved = async (): Promise<void> => {
        setCreatingSaved(true);
        try {
            const roomId = await store.resolveSavedRoom(true);
            if (!roomId) throw new Error("no saved room");
            dis.dispatch<ViewRoomPayload>({ action: Action.ViewRoom, room_id: roomId, metricsTrigger: "RoomList" });
        } catch (e) {
            logger.warn("psst: creating the Saved room failed", e);
            Modal.createDialog(ErrorDialog, {
                title: _t("common|error"),
                description: _t("psst_organize|saved_create_failed"),
            });
        } finally {
            setCreatingSaved(false);
        }
    };

    const folders = store.folders;
    // PSST (R-2701): "Komunity / Communities" tab (shown when the user is in a community or has folders)
    const communities = joinedCommunities(client);
    // PSST (R-2701-UX, B2): inside a community there is no "Komunity" tab (it would list every community)
    const communitiesSelected = store.communitiesSelected && !inCommunity;
    const selected = communitiesSelected ? "psst:communities" : store.selectedFolderId;
    const communitiesUnread = communities.reduce((sum, space) => sum + communityUnreadCount(space.roomId), 0);

    return (
        <div className="mx_PsstRoomListTop">
            {!store.savedRoomId && (
                <AccessibleButton
                    className="mx_PsstSavedRow"
                    onClick={() => void openSaved()}
                    disabled={creatingSaved}
                    data-testid="psst-saved-row"
                >
                    <SaveIcon className="mx_PsstSavedRow_icon" />
                    <span className="mx_PsstSavedRow_text">
                        <span className="mx_PsstSavedRow_title">{_t("psst_organize|saved_title")}</span>
                        <span className="mx_PsstSavedRow_subtitle">{_t("psst_organize|saved_create_hint")}</span>
                    </span>
                </AccessibleButton>
            )}
            <div className="mx_PsstFolderTabs" role="tablist" aria-label={_t("psst_organize|folders_title")}>
                {(folders.length > 0 || (!inCommunity && (communities.length > 0 || communitiesSelected))) && (
                    <>
                        <AccessibleButton
                            role="tab"
                            aria-selected={!selected}
                            className={"mx_PsstTab" + (!selected ? " mx_PsstSelected" : "")}
                            onClick={() => store.selectFolder(null)}
                        >
                            {_t("psst_organize|folder_all")}
                        </AccessibleButton>
                        {folders.map((folder) => {
                            const unread = store.unreadCount(folder);
                            return (
                                <AccessibleButton
                                    key={folder.id}
                                    role="tab"
                                    aria-selected={selected === folder.id}
                                    className={"mx_PsstTab" + (selected === folder.id ? " mx_PsstSelected" : "")}
                                    onClick={() => store.selectFolder(folder.id)}
                                >
                                    {folderTitle(folder)}
                                    {unread > 0 && <span className="mx_PsstTab_count">{unread}</span>}
                                </AccessibleButton>
                            );
                        })}
                        {!inCommunity && (
                            <AccessibleButton
                                role="tab"
                                aria-selected={communitiesSelected}
                                className={"mx_PsstTab" + (communitiesSelected ? " mx_PsstSelected" : "")}
                                onClick={() => store.selectCommunities()}
                                data-testid="psst-communities-tab"
                            >
                                {_t("psst_communities|communities")}
                                {communitiesUnread > 0 && <span className="mx_PsstTab_count">{communitiesUnread}</span>}
                            </AccessibleButton>
                        )}
                    </>
                )}
                <span className="mx_PsstFolderTabs_spacer" />
                <AccessibleButton
                    className="mx_PsstIconButton"
                    onClick={() => {
                        Modal.createDialog(PsstFoldersDialog, { rooms: joinedRooms() });
                    }}
                    title={_t("psst_organize|folders_edit")}
                    aria-label={_t("psst_organize|folders_edit")}
                >
                    <FolderIcon />
                </AccessibleButton>
                <AccessibleButton
                    className="mx_PsstIconButton"
                    onClick={() => {
                        Modal.createDialog(PsstChannelCreateDialog, {});
                    }}
                    title={_t("psst_rooms|home_new_channel")}
                    aria-label={_t("psst_rooms|home_new_channel")}
                >
                    📣
                </AccessibleButton>
            </div>
        </div>
    );
}
