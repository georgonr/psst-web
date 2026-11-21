/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (D95, D96): per-chat privacy settings shared by all psst clients (docs/psst-26.11.1-spec.md).
 *
 * - Disappearing messages: `m.room.retention` (MSC1763) `{"max_lifetime": <ms>}`, off = `{}`. The server purges, the
 *   js-sdk (`unstableMSC1763Retention`, setting `feature_retention`) drops expired events locally; on top of that
 *   expired messages are hidden from the timeline (`shouldHideEvent`).
 * - Screen protection: `eu.macet.psst.screen_protection` `{"enabled": true|false}`.
 * - Screenshot notice (sent by the psst iOS / Android apps): `m.notice` with `"eu.macet.psst.screenshot": true`.
 */

import { type MatrixClient, type MatrixEvent, type Room, type RoomState } from "matrix-js-sdk/src/matrix";

import { _t } from "../languageHandler";
import { formatDuration } from "../DateUtils";

export const PSST_RETENTION_EVENT_TYPE = "m.room.retention" as const;
/** Unstable name the js-sdk also reads (and prefers when both exist). */
export const PSST_RETENTION_EVENT_TYPE_UNSTABLE = "org.matrix.msc1763.retention";
export const PSST_SCREEN_PROTECTION_EVENT_TYPE = "eu.macet.psst.screen_protection" as const;
export const PSST_SCREENSHOT_NOTICE_KEY = "eu.macet.psst.screenshot";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/** The choices psst offers, in ms. 0 = off. */
export const PSST_RETENTION_CHOICES = [0, 5 * MINUTE, HOUR, DAY, WEEK] as const;

/** Label of a `max_lifetime` value ("Off", "5 minutes" … or "Custom (3d)" for a value set by another client). */
export function retentionLabel(maxLifetime: number | null): string {
    switch (maxLifetime) {
        case null:
        case 0:
            return _t("psst_room_privacy|retention_off");
        case 5 * MINUTE:
            return _t("psst_room_privacy|retention_5m");
        case HOUR:
            return _t("psst_room_privacy|retention_1h");
        case DAY:
            return _t("psst_room_privacy|retention_1d");
        case WEEK:
            return _t("psst_room_privacy|retention_1w");
        default:
            return _t("psst_room_privacy|retention_custom", { duration: formatDuration(maxLifetime) });
    }
}

/** `max_lifetime` of a retention event content, or null when off / invalid. */
export function maxLifetimeFromContent(content: Record<string, unknown> | undefined): number | null {
    const value = content?.["max_lifetime"];
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

/** The room's current disappearing-messages time in ms, or null when off. Same precedence as the js-sdk. */
export function getRoomMaxLifetime(state: RoomState | undefined): number | null {
    if (!state) return null;
    const ev =
        state.getStateEvents(PSST_RETENTION_EVENT_TYPE_UNSTABLE, "") ??
        state.getStateEvents(PSST_RETENTION_EVENT_TYPE, "");
    return maxLifetimeFromContent(ev?.getContent());
}

/** Whether `ev` is a message (not state) older than the room's disappearing-messages time. */
export function isExpiredByRetention(ev: MatrixEvent, room: Room | null | undefined, now = Date.now()): boolean {
    if (!room || ev.isState()) return false;
    const maxLifetime = getRoomMaxLifetime(room.currentState);
    if (!maxLifetime) return false;
    return ev.getTs() + maxLifetime < now;
}

/** Whether the js-sdk removed `ev` locally because of the retention policy (synthetic redaction). */
export function isRetentionRedaction(ev: MatrixEvent): boolean {
    const because = ev.getUnsigned().redacted_because;
    return (
        !!because && because.event_id === "$synthetic_redaction" && because.content?.["reason"] === "Retention policy"
    );
}

/** Whether the user may change the room's disappearing messages. */
export function canChangeRetention(room: Room, client: MatrixClient): boolean {
    return room.currentState.mayClientSendStateEvent(PSST_RETENTION_EVENT_TYPE, client);
}

/** Turn disappearing messages off (0) or on. */
export async function setRoomRetention(client: MatrixClient, roomId: string, maxLifetime: number): Promise<void> {
    const content = maxLifetime > 0 ? { max_lifetime: maxLifetime } : {};
    await client.sendStateEvent(roomId, PSST_RETENTION_EVENT_TYPE, content, "");
}

export function isScreenProtectionEnabled(state: RoomState | undefined): boolean {
    return state?.getStateEvents(PSST_SCREEN_PROTECTION_EVENT_TYPE, "")?.getContent()["enabled"] === true;
}

export function canChangeScreenProtection(room: Room, client: MatrixClient): boolean {
    return room.currentState.mayClientSendStateEvent(PSST_SCREEN_PROTECTION_EVENT_TYPE, client);
}

export async function setScreenProtection(client: MatrixClient, roomId: string, enabled: boolean): Promise<void> {
    await client.sendStateEvent(roomId, PSST_SCREEN_PROTECTION_EVENT_TYPE, { enabled }, "");
}

/** Timeline text for `m.room.retention`, null when it is not a change to show. */
export function textForRetentionEvent(ev: MatrixEvent, senderName: string): string | null {
    if (ev.getStateKey() !== "") return null;
    const maxLifetime = maxLifetimeFromContent(ev.getContent());
    if (maxLifetime === null) {
        // Off: only worth a line when it was on before (a room created with `{}` says nothing).
        if (maxLifetimeFromContent(ev.getPrevContent()) === null) return null;
        return _t("psst_room_privacy|timeline_retention_off", { senderName });
    }
    return _t("psst_room_privacy|timeline_retention_on", {
        senderName,
        duration: retentionLabel(maxLifetime),
    });
}

/** Timeline text for `eu.macet.psst.screen_protection`, null when it is not a change to show. */
export function textForScreenProtectionEvent(ev: MatrixEvent, senderName: string): string | null {
    if (ev.getStateKey() !== "") return null;
    const enabled = ev.getContent()["enabled"] === true;
    const wasEnabled = ev.getPrevContent()["enabled"] === true;
    if (enabled) return _t("psst_room_privacy|timeline_screen_protection_on", { senderName });
    if (!wasEnabled) return null;
    return _t("psst_room_privacy|timeline_screen_protection_off", { senderName });
}
