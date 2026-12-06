/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";
import { copyPlainTextToClipboard } from "@element-hq/element-web-shared-utils";

import { _t } from "../../languageHandler";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import Modal from "../../Modal";
import ErrorDialog from "../../components/views/dialogs/ErrorDialog";
import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { leaveSpace } from "../../utils/leave-behaviour";
import { useRoomChangeCounter } from "../rooms/roomHooks";
import { PsstWelcomeSettings } from "../rooms/PsstWelcome";
import { PsstChannelCreateDialog } from "../rooms/PsstChannelCreateDialog";
import { communityLink, viaServerOf } from "./communities";
import { showPartialResult } from "./communityDialogs";
import {
    announcementsRoomIdOf,
    canManageChildren,
    communityAdmins,
    isCommunityAdmin,
    joinAnnouncements,
    roomLabel,
    setCommunityAdmin,
} from "./communityEvents";

function viewRoom(roomId: string): void {
    dis.dispatch<ViewRoomPayload>({ action: Action.ViewRoom, room_id: roomId, metricsTrigger: undefined });
}

function showError(description: string): void {
    Modal.createDialog(ErrorDialog, { title: _t("common|error"), description });
}

/** Community admins: list, add (PL 100 in the space and its rooms where possible), remove (PL 0). */
function AdminsSection({ space }: { space: Room }): JSX.Element {
    const client = useMatrixClientContext();
    const me = client.getSafeUserId();
    const [busy, setBusy] = useState(false);
    const [candidate, setCandidate] = useState("");
    const admins = communityAdmins(space);
    const iAmAdmin = isCommunityAdmin(space, me);
    const candidates = space
        .getJoinedMembers()
        .filter((m) => !admins.some((a) => a.userId === m.userId))
        .sort((a, b) => (a.name || a.userId).localeCompare(b.name || b.userId));

    const change = async (userId: string, admin: boolean): Promise<void> => {
        setBusy(true);
        try {
            const result = await setCommunityAdmin(client, space, userId, admin);
            if (result.done.length === 0) showError(_t("psst_communities|admin_failed"));
            else showPartialResult(result.failed, (id) => roomLabel(client, id), "admin");
            setCandidate("");
        } catch (e) {
            logger.warn("psst: changing community admins failed", e);
            showError(_t("psst_communities|admin_failed"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="mx_PsstCommunityPanel_section" data-testid="psst-community-admins">
            <h3>{_t("psst_communities|admins")}</h3>
            <ul className="mx_PsstCommunityPanel_admins">
                {admins.map((a) => (
                    <li key={a.userId}>
                        <span title={a.userId}>{a.name}</span>
                        {iAmAdmin && (a.userId === me || admins.length > 1) && (
                            <AccessibleButton
                                kind="link_inline"
                                disabled={busy}
                                onClick={() => void change(a.userId, false)}
                            >
                                {_t("psst_communities|admin_remove")}
                            </AccessibleButton>
                        )}
                    </li>
                ))}
            </ul>
            {iAmAdmin && candidates.length > 0 && (
                <div className="mx_PsstCommunityPanel_row">
                    <select
                        value={candidate}
                        onChange={(e) => setCandidate(e.target.value)}
                        disabled={busy}
                        aria-label={_t("psst_communities|admin_add_placeholder")}
                    >
                        <option value="">{_t("psst_communities|admin_add_placeholder")}</option>
                        {candidates.map((m) => (
                            <option key={m.userId} value={m.userId}>
                                {m.name || m.userId}
                            </option>
                        ))}
                    </select>
                    <AccessibleButton
                        kind="primary_outline"
                        disabled={busy || !candidate}
                        onClick={() => void change(candidate, true)}
                    >
                        {_t("psst_communities|admin_add")}
                    </AccessibleButton>
                </div>
            )}
            <p className="mx_PsstCommunityPanel_footer">{_t("psst_communities|admins_footer")}</p>
        </div>
    );
}

/**
 * PSST (R-2701, part A): on the community screen (the landing page of the space), above the list of its groups and
 * channels — the announcements channel, the invite link, leaving; for admins also the admins, the welcome message
 * (stored in the announcements channel) and a new channel in the community. Name, description and icon are edited in
 * the space settings.
 */
export function PsstCommunityPanel({ space }: { space: Room }): JSX.Element | null {
    const client = useMatrixClientContext();
    useRoomChangeCounter(space);
    const [copied, setCopied] = useState(false);
    const [opening, setOpening] = useState(false);
    if (space.getMyMembership() !== KnownMembership.Join) return null;
    const me = client.getSafeUserId();
    const announcementsId = announcementsRoomIdOf(space);
    const announcements = announcementsId ? client.getRoom(announcementsId) : null;
    const link = communityLink(space.getCanonicalAlias() ?? space.roomId, [viaServerOf(me)]);

    const openAnnouncements = async (): Promise<void> => {
        if (!announcementsId) return;
        setOpening(true);
        try {
            const room = await joinAnnouncements(client, space);
            viewRoom(room?.roomId ?? announcementsId);
        } catch (e) {
            logger.warn("psst: opening the announcements failed", e);
            showError(_t("psst_communities|join_failed"));
        } finally {
            setOpening(false);
        }
    };

    const onCopy = async (): Promise<void> => {
        if (await copyPlainTextToClipboard(link)) {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
        }
    };

    return (
        <div className="mx_PsstCommunityPanel" data-testid="psst-community-panel">
            <div className="mx_PsstCommunityPanel_row">
                {announcementsId && (
                    <AccessibleButton kind="primary" disabled={opening} onClick={() => void openAnnouncements()}>
                        📣 {announcements?.name ?? _t("psst_communities|announcements_name")}
                    </AccessibleButton>
                )}
                <AccessibleButton kind="primary_outline" onClick={() => void onCopy()} title={link}>
                    🔗 {copied ? _t("psst_communities|link_copied") : _t("psst_communities|copy_link")}
                </AccessibleButton>
                {canManageChildren(space, me) && (
                    <AccessibleButton
                        kind="primary_outline"
                        onClick={() => {
                            Modal.createDialog(PsstChannelCreateDialog, { community: space });
                        }}
                    >
                        📣 {_t("psst_communities|new_channel")}
                    </AccessibleButton>
                )}
                <AccessibleButton kind="danger_outline" onClick={() => leaveSpace(space)}>
                    {_t("psst_communities|leave")}
                </AccessibleButton>
            </div>
            <div className="mx_PsstCommunityPanel_link">
                {_t("psst_communities|invite_link")}: <code>{link}</code>
            </div>
            <AdminsSection space={space} />
            {announcements && announcements.getMyMembership() === KnownMembership.Join && (
                <PsstWelcomeSettings room={announcements} description={_t("psst_communities|welcome_footer")} />
            )}
        </div>
    );
}
