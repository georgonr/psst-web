/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX } from "react";
import { EventStatus, EventType, type MatrixClient, type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { SaveIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../languageHandler";
import { getUserLanguage } from "../../i18n/settings";
import { IconizedContextMenuOption } from "../../components/views/context_menus/IconizedContextMenu";
import Modal from "../../Modal";
import ErrorDialog from "../../components/views/dialogs/ErrorDialog";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { isNoForwardEvent } from "./noForward";
import { PsstOrganizeStore } from "./PsstOrganizeStore";
import {
    isTextMsgtype,
    resendableContent,
    savedAttribution,
    savedMediaAttributionContent,
    savedQuoteContent,
    type PsstSavedSource,
} from "./saved";
import { type JsonObject } from "../psstText";

/** "28 Nov 2026, 15:47" in the user's language. */
export function formatSavedDate(ts: number): string {
    const date = new Date(Number.isFinite(ts) && ts > 0 ? ts : Date.now());
    return new Intl.DateTimeFormat(getUserLanguage(), { dateStyle: "medium", timeStyle: "short" }).format(date);
}

/** Whether the event can be copied into Saved (a sent, decrypted message or sticker, not in a no-forward room). */
export function canSaveToSaved(client: MatrixClient, ev: MatrixEvent): boolean {
    if (ev.isRedacted() || ev.isDecryptionFailure() || ev.isState()) return false;
    if (ev.status !== null && ev.status !== EventStatus.SENT) return false;
    const type = ev.getType();
    if (type !== EventType.RoomMessage && type !== EventType.Sticker) return false;
    if (ev.getRoomId() === PsstOrganizeStore.instance.savedRoomId) return false;
    return !isNoForwardEvent(client, ev);
}

/**
 * Copies a message into the Saved room: text as a quote (sender · room · time), media by re-sending the same
 * (encrypted) content — the forwarding path, the file stays the same upload — plus a notice saying where it came from.
 */
export async function saveEventToSaved(client: MatrixClient, ev: MatrixEvent): Promise<boolean> {
    if (!canSaveToSaved(client, ev)) return false;
    const savedRoomId = await PsstOrganizeStore.instance.resolveSavedRoom(true);
    if (!savedRoomId) return false;
    const room = client.getRoom(ev.getRoomId());
    const source: PsstSavedSource = {
        roomId: ev.getRoomId()!,
        roomName: room?.name ?? ev.getRoomId()!,
        eventId: ev.getId(),
        senderId: ev.getSender() ?? "",
        senderName: ev.sender?.name ?? "",
        ts: ev.getTs(),
    };
    const attribution = savedAttribution(source, formatSavedDate);
    const content = ev.getContent() as JsonObject;
    if (ev.getType() === EventType.RoomMessage && isTextMsgtype(content["msgtype"])) {
        const body = typeof content["body"] === "string" ? content["body"] : "";
        await client.sendEvent(
            savedRoomId,
            EventType.RoomMessage,
            savedQuoteContent(body, source, attribution) as never,
        );
        return true;
    }
    await client.sendEvent(savedRoomId, ev.getType() as never, resendableContent(content) as never);
    await client.sendEvent(
        savedRoomId,
        EventType.RoomMessage,
        savedMediaAttributionContent(source, attribution) as never,
    );
    return true;
}

interface OptionProps {
    mxEvent: MatrixEvent;
    closeMenu: () => void;
}

/** PSST (R-2612, L2-10): "Save to Saved" in the message context menu. */
export function PsstSaveToSavedOption({ mxEvent, closeMenu }: OptionProps): JSX.Element | null {
    const client = MatrixClientPeg.safeGet();
    if (!canSaveToSaved(client, mxEvent)) return null;
    const onClick = async (): Promise<void> => {
        closeMenu();
        let ok = false;
        try {
            ok = await saveEventToSaved(client, mxEvent);
        } catch (e) {
            logger.warn("psst: saving to Saved failed", e);
        }
        if (!ok) {
            Modal.createDialog(ErrorDialog, {
                title: _t("common|error"),
                description: _t("psst_organize|saved_failed"),
            });
        }
    };
    return (
        <IconizedContextMenuOption
            icon={<SaveIcon />}
            label={_t("psst_organize|saved_action")}
            onClick={() => void onClick()}
        />
    );
}
