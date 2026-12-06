/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import BaseAvatar from "../../components/views/avatars/BaseAvatar";
import { mediaFromMxc } from "../../customisations/Media";
import { childAction, previewFromSummary } from "./communities";

interface Props {
    /** The room summary (`GET /_matrix/client/v1/room_summary/{id}`). */
    summary: unknown;
    viaServers: string[];
    joining: boolean;
    onJoin(this: void): void;
}

/** Whether the room summary describes a community (a space), so the room view shows {@link PsstCommunityPreview}. */
export function isCommunitySummary(summary: unknown): boolean {
    return previewFromSummary(summary) !== null;
}

/**
 * PSST (R-2701, part A): what a psst.pro/c/… (or /r/… to a space) link opens when the user is not in the community
 * yet — icon, name, description and member count from the room summary, and "Pridať sa / Join" (joining the space
 * also joins its announcements channel) or "Požiadať o vstup / Request to join" for a community on approval.
 */
export function PsstCommunityPreview({ summary, viaServers, joining, onJoin }: Props): JSX.Element | null {
    const preview = previewFromSummary(summary);
    const [knocking, setKnocking] = useState(false);
    const [knocked, setKnocked] = useState(false);
    const [failed, setFailed] = useState(false);
    if (!preview) return null;
    const action = childAction(knocked ? "knock" : preview.membership, preview.joinRule);

    const onKnock = async (): Promise<void> => {
        setKnocking(true);
        setFailed(false);
        try {
            await MatrixClientPeg.safeGet().knockRoom(preview.roomId, { viaServers });
            setKnocked(true);
        } catch (e) {
            logger.warn("psst: request to join the community failed", e);
            setFailed(true);
        } finally {
            setKnocking(false);
        }
    };

    let button: JSX.Element;
    if (action === "pending") {
        button = (
            <AccessibleButton kind="primary_outline" disabled onClick={null}>
                {_t("psst_communities|request_pending")}
            </AccessibleButton>
        );
    } else if (action === "knock") {
        button = (
            <AccessibleButton kind="primary" disabled={knocking} onClick={() => void onKnock()}>
                {_t("psst_communities|request_join")}
            </AccessibleButton>
        );
    } else {
        button = (
            <AccessibleButton kind="primary" disabled={joining} onClick={onJoin}>
                {_t("psst_communities|join")}
            </AccessibleButton>
        );
    }

    return (
        <div className="mx_PsstCommunityPreview" data-testid="psst-community-preview">
            <BaseAvatar
                name={preview.name}
                idName={preview.roomId}
                url={preview.avatarUrl ? mediaFromMxc(preview.avatarUrl).getSquareThumbnailHttp(80) : null}
                size="80px"
                type="square"
            />
            <div className="mx_PsstCommunityPreview_kind">{_t("psst_communities|community")}</div>
            <h1 className="mx_PsstCommunityPreview_name">{preview.name}</h1>
            <div className="mx_PsstCommunityPreview_members">
                {_t("psst_communities|members", { count: preview.memberCount })}
            </div>
            {preview.topic && <p className="mx_PsstCommunityPreview_topic">{preview.topic}</p>}
            {button}
            {failed && <p className="mx_PsstError">{_t("psst_communities|join_failed")}</p>}
        </div>
    );
}
