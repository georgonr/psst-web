/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useCallback, useEffect, useState } from "react";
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
import RightPanelStore from "../../stores/right-panel/RightPanelStore";
import { RightPanelPhases } from "../../stores/right-panel/RightPanelStorePhases";
import { UPDATE_EVENT } from "../../stores/AsyncStore";
import { useEventEmitterState } from "../../hooks/useEventEmitter";
import { isNoForwardRoom } from "../organize/noForward";
import { useNotificationState } from "../../hooks/useRoomNotificationState";
import { RoomNotifState } from "../../RoomNotifs";
import { channelInviteLink } from "./channels";
import { viaServerOf } from "../communities/communities";
import { channelStateOfRoom, discussionStateOfRoom, ensureDiscussionJoined } from "./channelEvents";
import { useRoomChangeCounter, showThreadOf } from "./roomHooks";
import {
    canManageTopics,
    collectTopics,
    createTopic,
    editTopic,
    setTopicClosed,
    topicsStateOfRoom,
} from "./topicEvents";
import { canRenameTopic, canToggleTopicClosed, isTopicClosed, type PsstTopic } from "./topics";
import { PsstTopicEditorDialog } from "./PsstTopicEditorDialog";
import { PsstWelcomeCard } from "./PsstWelcome";
import { PsstPttBar } from "../ptt/PsstPttBar";

const autoJoinTried = new Set<string>();

function viewRoom(roomId: string): void {
    dis.dispatch<ViewRoomPayload>({ action: Action.ViewRoom, room_id: roomId, metricsTrigger: undefined });
}

function showError(e: unknown, description: string): void {
    logger.warn("psst:", e);
    Modal.createDialog(ErrorDialog, { title: _t("common|error"), description });
}

/**
 * Channel: "Channel · N subscribers" (PSST (R-2701, B2): joined members, Slovak plural forms) + mute toggle + channel
 * link + open discussion; joins the discussion room on first open.
 */
function ChannelBanner({ room }: { room: Room }): JSX.Element | null {
    const client = useMatrixClientContext();
    const channel = channelStateOfRoom(room);
    const discussionId = channel?.discussionRoomId;
    const [notifState, setNotifState] = useNotificationState(room);
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        if (!channel || !discussionId || autoJoinTried.has(discussionId)) return;
        if (room.getMyMembership() !== KnownMembership.Join) return;
        if (client.getRoom(discussionId)?.getMyMembership() === KnownMembership.Join) return;
        autoJoinTried.add(discussionId);
        ensureDiscussionJoined(client, channel).catch((e) => logger.warn("psst: joining the discussion failed", e));
    }, [client, room, channel, discussionId]);

    if (!channel) return null;
    const subscribers = room.getJoinedMemberCount();
    const muted = notifState === RoomNotifState.Mute;
    const onCopyLink = async (): Promise<void> => {
        const link = channelInviteLink(
            room.roomId,
            room.getCanonicalAlias() ?? undefined,
            viaServerOf(client.getSafeUserId()),
        );
        if (await copyPlainTextToClipboard(link)) {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
        }
    };
    return (
        <div className="mx_PsstRoomBanner" data-testid="psst-channel-banner">
            <span className="mx_PsstRoomBanner_title">📣 {_t("psst_rooms|channel_banner_title")}</span>
            <span className="mx_PsstRoomBanner_text" data-testid="psst-channel-subscribers">
                {_t("psst_rooms|channel_subscribers", { count: subscribers })}
            </span>
            <AccessibleButton
                kind="link_inline"
                onClick={() => setNotifState(muted ? RoomNotifState.AllMessages : RoomNotifState.Mute)}
                aria-pressed={muted}
            >
                {muted ? "🔕 " + _t("psst_rooms|channel_unmute") : "🔔 " + _t("psst_rooms|channel_mute")}
            </AccessibleButton>
            <AccessibleButton kind="link_inline" onClick={() => void onCopyLink()}>
                {copied ? _t("psst_rooms|channel_link_copied") : "🔗 " + _t("psst_rooms|channel_link")}
            </AccessibleButton>
            {discussionId && (
                <AccessibleButton kind="link_inline" onClick={() => viewRoom(discussionId)}>
                    {_t("psst_rooms|channel_info_discussion")}
                </AccessibleButton>
            )}
        </div>
    );
}

/** Discussion room: "Comments on the posts of a channel." + open channel. */
function DiscussionBanner({ room }: { room: Room }): JSX.Element | null {
    const discussion = discussionStateOfRoom(room);
    if (!discussion) return null;
    return (
        <div className="mx_PsstRoomBanner" data-testid="psst-discussion-banner">
            <span className="mx_PsstRoomBanner_title">💬 {_t("psst_rooms|channel_banner_discussion")}</span>
            <span className="mx_PsstRoomBanner_text">{_t("psst_rooms|discussion_banner")}</span>
            <AccessibleButton kind="link_inline" onClick={() => viewRoom(discussion.channelRoomId)}>
                {_t("psst_rooms|discussion_banner_open")}
            </AccessibleButton>
        </div>
    );
}

/** The thread shown in the right panel of this room, if any. */
function useOpenThreadId(roomId: string): string | undefined {
    const read = useCallback(() => {
        const card = RightPanelStore.instance.currentCardForRoom(roomId);
        if (!RightPanelStore.instance.isOpenForRoom(roomId) || card.phase !== RightPanelPhases.ThreadView) {
            return undefined;
        }
        return card.state?.threadHeadEvent?.getId();
    }, [roomId]);
    return useEventEmitterState(RightPanelStore.instance, UPDATE_EVENT, read);
}

/** Topics as tabs over the threads of a group with `eu.macet.psst.topics` {"enabled": true}. */
export function PsstTopicTabs({ room }: { room: Room }): JSX.Element | null {
    const client = useMatrixClientContext();
    useRoomChangeCounter(room);
    const [showClosed, setShowClosed] = useState(false);
    const openThreadId = useOpenThreadId(room.roomId);
    const state = topicsStateOfRoom(room);

    useEffect(() => {
        if (state.enabled) room.fetchRoomThreads().catch((e) => logger.warn("psst: fetching threads failed", e));
    }, [room, state.enabled]);

    if (!state.enabled) return null;
    const topics = collectTopics(room, state);
    const closedCount = topics.filter(isTopicClosed).length;
    const visible = showClosed ? topics : topics.filter((t) => !isTopicClosed(t));
    const selected = topics.find((t) => t.rootEventId === openThreadId);
    const me = client.getSafeUserId();
    const mayManage = canManageTopics(room, client);

    const onAll = (): void => {
        if (openThreadId) RightPanelStore.instance.hide(room.roomId);
    };
    const onNew = (): void => {
        Modal.createDialog(PsstTopicEditorDialog, {
            onSave: async (title: string) => {
                const eventId = await createTopic(client, room.roomId, title);
                window.setTimeout(() => showThreadOf(room, eventId), 0);
            },
        });
    };
    const onRename = (topic: PsstTopic): void => {
        Modal.createDialog(PsstTopicEditorDialog, {
            initialTitle: topic.title,
            onSave: (title: string) => editTopic(client, room.roomId, topic, title, topic.closedByAuthor),
        });
    };
    const onToggleClosed = (topic: PsstTopic): void => {
        setTopicClosed(client, room, topic, !isTopicClosed(topic)).catch((e) =>
            showError(e, _t("psst_rooms|topics_failed")),
        );
    };

    return (
        <div className="mx_PsstTopicTabs" role="tablist" aria-label={_t("psst_rooms|topics_title")}>
            <AccessibleButton
                role="tab"
                aria-selected={!selected}
                className={"mx_PsstTab" + (!selected ? " mx_PsstSelected" : "")}
                onClick={onAll}
            >
                {_t("psst_rooms|topics_all")}
            </AccessibleButton>
            {visible.map((topic) => (
                <AccessibleButton
                    key={topic.rootEventId}
                    role="tab"
                    aria-selected={topic === selected}
                    className={
                        "mx_PsstTab" +
                        (topic === selected ? " mx_PsstSelected" : "") +
                        (isTopicClosed(topic) ? " mx_PsstTab_closed" : "")
                    }
                    title={
                        topic.replyCount > 0
                            ? _t("psst_rooms|topics_replies", { count: topic.replyCount })
                            : _t("psst_rooms|topics_no_replies")
                    }
                    onClick={() => {
                        showThreadOf(room, topic.rootEventId);
                    }}
                >
                    {isTopicClosed(topic) ? "🔒" : "📌"} {topic.title}
                    {topic.replyCount > 0 && <span className="mx_PsstTab_count">{topic.replyCount}</span>}
                </AccessibleButton>
            ))}
            {closedCount > 0 && (
                <AccessibleButton kind="link_inline" onClick={() => setShowClosed(!showClosed)}>
                    {showClosed
                        ? _t("psst_rooms|topics_hide_closed")
                        : _t("psst_rooms|topics_show_closed", { count: closedCount })}
                </AccessibleButton>
            )}
            {room.getMyMembership() === KnownMembership.Join && (
                <AccessibleButton kind="link_inline" onClick={onNew}>
                    + {_t("psst_rooms|topics_new")}
                </AccessibleButton>
            )}
            {selected && canRenameTopic(selected, me) && (
                <AccessibleButton kind="link_inline" onClick={() => onRename(selected)}>
                    {_t("psst_rooms|topics_rename")}
                </AccessibleButton>
            )}
            {selected && canToggleTopicClosed(selected, me, mayManage) && (
                <AccessibleButton kind="link_inline" onClick={() => onToggleClosed(selected)}>
                    {isTopicClosed(selected) ? _t("psst_rooms|topics_reopen") : _t("psst_rooms|topics_close")}
                </AccessibleButton>
            )}
        </div>
    );
}

/**
 * PSST (R-2612): what psst shows above the timeline of a room — the channel / discussion banners (L2-02), the topic
 * tabs (L2-04) and a marker for no-forwarding (L2-12, used by CSS to turn off text selection in the timeline).
 */
export function PsstRoomTopBars({ room }: { room: Room }): JSX.Element {
    useRoomChangeCounter(room);
    return (
        <>
            <ChannelBanner room={room} />
            <DiscussionBanner room={room} />
            <PsstTopicTabs room={room} />
            {/* PSST (R-2701, F): the walkie-talkie bar */}
            <PsstPttBar room={room} />
            {/* PSST (R-2701, B1): the welcome card of a new member */}
            <PsstWelcomeCard room={room} />
            {isNoForwardRoom(room) && <div className="mx_PsstNoForwardMarker" hidden />}
        </>
    );
}
