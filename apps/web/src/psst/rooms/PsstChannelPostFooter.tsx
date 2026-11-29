/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { EventType, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import Modal from "../../Modal";
import ErrorDialog from "../../components/views/dialogs/ErrorDialog";
import { channelStateOfRoom, ensureAnchor, postSummary, toggleAnchorReaction } from "./channelEvents";
import { PSST_CHANNEL_QUICK_REACTIONS } from "./channels";
import { useRoomChangeCounter, viewRoomAndThread } from "./roomHooks";

/**
 * PSST (R-2612, L2-03): under every post of a channel — the reactions and comment count of the post, read from its
 * anchor in the linked discussion room. "Comment" opens the anchor's thread in the discussion room (creating the
 * anchor first when nobody commented yet); reactions go to the anchor.
 */
export function PsstChannelPostFooter({ mxEvent }: { mxEvent: MatrixEvent }): JSX.Element | null {
    const client = useMatrixClientContext();
    const channelRoom = client.getRoom(mxEvent.getRoomId());
    const channel = channelStateOfRoom(channelRoom);
    const discussion = channel?.discussionRoomId ? client.getRoom(channel.discussionRoomId) : null;
    useRoomChangeCounter(discussion);
    const [picking, setPicking] = useState(false);
    const [busy, setBusy] = useState(false);

    const postId = mxEvent.getId();
    if (!channelRoom || !channel?.discussionRoomId || !postId || postId.startsWith("~")) return null;
    if (mxEvent.isState() || mxEvent.isRedacted() || mxEvent.getType() === EventType.Reaction) return null;
    if (mxEvent.isRelation()) return null; // edits, thread replies, …

    const summary = postSummary(discussion, channelRoom.roomId, postId);

    const fail = (e: unknown, description: string): void => {
        logger.warn("psst: channel action failed", e);
        Modal.createDialog(ErrorDialog, { title: _t("common|error"), description });
    };

    const onComments = async (): Promise<void> => {
        setBusy(true);
        try {
            const anchor = await ensureAnchor(client, channelRoom, mxEvent);
            if (!anchor) throw new Error("no anchor");
            viewRoomAndThread(anchor.discussion, anchor.anchorEventId);
        } catch (e) {
            fail(e, _t("psst_rooms|channel_comment_failed"));
        } finally {
            setBusy(false);
        }
    };

    const onReact = async (key: string): Promise<void> => {
        setPicking(false);
        setBusy(true);
        try {
            const anchor = await ensureAnchor(client, channelRoom, mxEvent);
            if (!anchor) throw new Error("no anchor");
            await toggleAnchorReaction(client, anchor.discussion, anchor.anchorEventId, key);
        } catch (e) {
            fail(e, _t("psst_rooms|channel_reaction_failed"));
        } finally {
            setBusy(false);
        }
    };

    const commentsLabel =
        summary.commentCount === 0
            ? _t("psst_rooms|channel_comments_none")
            : _t("psst_rooms|channel_comments_count", { count: summary.commentCount });

    return (
        <div className="mx_PsstChannelPostFooter" data-testid="psst-channel-post-footer">
            {summary.reactions.map((r) => (
                <AccessibleButton
                    key={r.key}
                    className={"mx_PsstChannelPostFooter_reaction" + (r.includesMe ? " mx_PsstSelected" : "")}
                    onClick={() => void onReact(r.key)}
                    disabled={busy}
                    aria-label={_t("psst_rooms|channel_react_a11y", { reaction: r.key })}
                    aria-pressed={r.includesMe}
                >
                    {r.key} {r.count}
                </AccessibleButton>
            ))}
            {picking ? (
                PSST_CHANNEL_QUICK_REACTIONS.map((key) => (
                    <AccessibleButton
                        key={key}
                        className="mx_PsstChannelPostFooter_reaction"
                        onClick={() => void onReact(key)}
                        disabled={busy}
                        aria-label={_t("psst_rooms|channel_react_a11y", { reaction: key })}
                    >
                        {key}
                    </AccessibleButton>
                ))
            ) : (
                <AccessibleButton
                    className="mx_PsstChannelPostFooter_reaction"
                    onClick={() => setPicking(true)}
                    disabled={busy}
                    aria-label={_t("action|react")}
                    title={_t("action|react")}
                >
                    ☺︎+
                </AccessibleButton>
            )}
            <AccessibleButton
                kind="link_inline"
                className="mx_PsstChannelPostFooter_comments"
                onClick={() => void onComments()}
                disabled={busy}
                aria-label={_t("psst_rooms|channel_comments_a11y", { label: commentsLabel })}
            >
                💬 {commentsLabel}
            </AccessibleButton>
        </div>
    );
}
