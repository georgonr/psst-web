/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612): psst tools in the composer's "more" menu — GIF (L2-13), round video (L2-06), schedule a message
 * and the waiting scheduled messages (L2-09), search with filters (L2-14).
 */

import React, { type JSX, type ReactElement, useContext } from "react";
import { type IEventRelation, type Room, THREAD_RELATION_TYPE } from "matrix-js-sdk/src/matrix";
import {
    CalendarIcon,
    ImageIcon,
    SearchIcon,
    TimeIcon,
    VideoCallIcon,
} from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../languageHandler";
import Modal from "../Modal";
import { CollapsibleButton, OverflowMenuContext } from "../components/views/rooms/CollapsibleButton";
import GifPickerDialog from "./gif/GifPickerDialog";
import RoundVideoRecorderDialog from "./media/RoundVideoRecorderDialog";
import { ScheduleMessageDialog, ScheduledMessagesDialog } from "./schedule/ScheduleDialogs";
import PsstSearchDialog from "./search/PsstSearchDialog";

interface ToolProps {
    room: Room;
    relation?: IEventRelation;
}

function useCloseMenu(): () => void {
    const close = useContext(OverflowMenuContext);
    return () => close?.();
}

function GifButton({ room, relation }: ToolProps): JSX.Element {
    const closeMenu = useCloseMenu();
    return (
        <CollapsibleButton
            className="mx_MessageComposer_button"
            title={_t("psst_gif|attach")}
            onClick={() => {
                closeMenu();
                Modal.createDialog(GifPickerDialog, { room, relation });
            }}
        >
            <ImageIcon />
        </CollapsibleButton>
    );
}

function RoundVideoButton({ room, relation }: ToolProps): JSX.Element {
    const closeMenu = useCloseMenu();
    return (
        <CollapsibleButton
            className="mx_MessageComposer_button"
            title={_t("psst_media|round_video")}
            onClick={() => {
                closeMenu();
                Modal.createDialog(RoundVideoRecorderDialog, { room, relation });
            }}
        >
            <VideoCallIcon />
        </CollapsibleButton>
    );
}

function ScheduleButton({ room }: ToolProps): JSX.Element {
    const closeMenu = useCloseMenu();
    return (
        <CollapsibleButton
            className="mx_MessageComposer_button"
            title={_t("psst_schedule|attach")}
            onClick={() => {
                closeMenu();
                Modal.createDialog(ScheduleMessageDialog, { room });
            }}
        >
            <TimeIcon />
        </CollapsibleButton>
    );
}

function ScheduledListButton({ room }: ToolProps): JSX.Element {
    const closeMenu = useCloseMenu();
    return (
        <CollapsibleButton
            className="mx_MessageComposer_button"
            title={_t("psst_schedule|list_title")}
            onClick={() => {
                closeMenu();
                Modal.createDialog(ScheduledMessagesDialog, { room });
            }}
        >
            <CalendarIcon />
        </CollapsibleButton>
    );
}

function SearchButton({ room }: ToolProps): JSX.Element {
    const closeMenu = useCloseMenu();
    return (
        <CollapsibleButton
            className="mx_MessageComposer_button"
            title={_t("psst_search|entry")}
            onClick={() => {
                closeMenu();
                Modal.createDialog(PsstSearchDialog, { room });
            }}
        >
            <SearchIcon />
        </CollapsibleButton>
    );
}

/** The psst tools for the composer's "more" menu. */
export function psstComposerTools(room: Room, relation?: IEventRelation): ReactElement[] {
    const inThread = relation?.rel_type === THREAD_RELATION_TYPE.name;
    const tools = [
        <GifButton key="psst_gif" room={room} relation={relation} />,
        <RoundVideoButton key="psst_round_video" room={room} relation={relation} />,
    ];
    // Scheduled messages go to the main timeline (like iOS).
    if (!inThread) {
        tools.push(<ScheduleButton key="psst_schedule" room={room} />);
        tools.push(<ScheduledListButton key="psst_scheduled" room={room} />);
    }
    tools.push(<SearchButton key="psst_search" room={room} />);
    return tools;
}
