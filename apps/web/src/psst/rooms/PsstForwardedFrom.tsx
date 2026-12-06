/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX } from "react";
import { type MatrixEvent } from "matrix-js-sdk/src/matrix";

import { _t } from "../../languageHandler";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { channelNameFromFooter, parseForwardedFrom } from "./forwardedFrom";

/** Whether the message was forwarded from a channel post (`eu.macet.psst.forwarded_from`). */
export function hasForwardSource(ev: MatrixEvent): boolean {
    return !ev.isRedacted() && parseForwardedFrom(ev.getContent()) !== null;
}

/**
 * PSST (R-2701, B3): "Forwarded from <channel>" above a forwarded channel post; opens the post (permalink). The
 * channel name comes from the room when the user is in it, else from the readable footer of the text.
 */
export function PsstForwardedFrom({ mxEvent }: { mxEvent: MatrixEvent }): JSX.Element | null {
    const content = mxEvent.getContent();
    const source = parseForwardedFrom(content);
    if (!source || mxEvent.isRedacted()) return null;
    const name = MatrixClientPeg.get()?.getRoom(source.roomId)?.name ?? channelNameFromFooter(content["body"], source);
    const label = name ? _t("psst_rooms|forwarded_from", { channel: name }) : _t("psst_rooms|forwarded_from_channel");
    const open = (): void => {
        dis.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: source.roomId,
            event_id: source.eventId,
            highlighted: true,
            via_servers: source.via,
            metricsTrigger: undefined,
        });
    };
    return (
        <AccessibleButton
            kind="link_inline"
            className="mx_PsstForwardedFrom"
            onClick={open}
            data-testid="psst-forwarded-from"
        >
            ↪ {label}
        </AccessibleButton>
    );
}
