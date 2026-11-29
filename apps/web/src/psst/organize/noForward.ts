/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-12): "No forwarding / saving" — room state `eu.macet.psst.no_forward`, state key "", content
 * {"enabled": true|false}, identical to psst iOS (`Components/PsstOrganize`, PsstNoForward.swift). Only members whose
 * power level allows sending that state event (admins by default) may change it.
 *
 * When on, psst hides forward, copy (link / selection), share, download / save media and "Save to Saved" for the
 * messages of that room. It is a courtesy restriction only: other Matrix clients ignore it and it can't stop
 * screenshots — the texts say so.
 */

import { type MatrixClient, type MatrixEvent, type Room, type RoomState } from "matrix-js-sdk/src/matrix";

import { _t } from "../../languageHandler";
import { isJsonObject, jsonBool } from "../psstText";

export const PSST_NO_FORWARD_EVENT_TYPE = "eu.macet.psst.no_forward";

export function isNoForwardContentEnabled(content: unknown): boolean {
    return isJsonObject(content) ? (jsonBool(content["enabled"]) ?? false) : false;
}

export function noForwardContent(enabled: boolean): { enabled: boolean } {
    return { enabled };
}

export function isNoForwardEnabledInState(state: RoomState | undefined | null): boolean {
    const ev = state?.getStateEvents(PSST_NO_FORWARD_EVENT_TYPE, "");
    return isNoForwardContentEnabled(ev?.getContent());
}

export function isNoForwardRoom(room: Room | null | undefined): boolean {
    return isNoForwardEnabledInState(room?.currentState);
}

/** Whether forwarding / saving the event is restricted (the event's room has no-forwarding on). */
export function isNoForwardEvent(client: MatrixClient | null | undefined, ev: MatrixEvent): boolean {
    const roomId = ev.getRoomId();
    if (!client || !roomId) return false;
    return isNoForwardRoom(client.getRoom(roomId));
}

export function canChangeNoForward(room: Room, client: MatrixClient): boolean {
    return room.currentState.mayClientSendStateEvent(PSST_NO_FORWARD_EVENT_TYPE, client);
}

export async function setNoForward(client: MatrixClient, roomId: string, enabled: boolean): Promise<void> {
    await client.sendStateEvent(roomId, PSST_NO_FORWARD_EVENT_TYPE as never, noForwardContent(enabled) as never, "");
}

/** Timeline text for `eu.macet.psst.no_forward`, null when it is not a change to show. */
export function textForNoForwardEvent(ev: MatrixEvent, senderName: string): string | null {
    if (ev.getStateKey() !== "") return null;
    if (isNoForwardContentEnabled(ev.getContent())) return _t("psst_organize|nf_state_on", { senderName });
    // Off: only worth a line when it was on before.
    if (!isNoForwardContentEnabled(ev.getPrevContent())) return null;
    return _t("psst_organize|nf_state_off", { senderName });
}
