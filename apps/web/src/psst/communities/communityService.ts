/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, part A): joining a community also joins its announcements channel. Runs for every way of joining a
 * space (community preview, invite, Element's own space UI): when this device sees the user's own fresh join of a
 * space with `eu.macet.psst.community`, it joins the announcements channel once. A member who leaves the channel
 * later is not pulled back in.
 */

import { type MatrixClient, type MatrixEvent, type Room, RoomEvent, RoomStateEvent } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { readJSON, writeJSON } from "../common/matrixRaw";
import { announcementsRoomIdOf, joinAnnouncements } from "./communityEvents";

const HANDLED_KEY = "psst_community_announcements_joined";
/** Only joins this recent trigger the auto-join (older ones were handled, or deliberately left, earlier). */
const FRESH_JOIN_MS = 24 * 60 * 60 * 1000;

export function startPsstCommunities(client: MatrixClient): () => void {
    const handled = new Set<string>(readJSON<string[]>(HANDLED_KEY) ?? []);
    const pending = new Set<string>();

    const consider = (space: Room): void => {
        if (!space.isSpaceRoom() || handled.has(space.roomId) || pending.has(space.roomId)) return;
        if (space.getMyMembership() !== KnownMembership.Join) return;
        const announcements = announcementsRoomIdOf(space);
        if (!announcements) return;
        const myJoin = space.getMember(client.getSafeUserId())?.events.member;
        const fresh = !!myJoin && Date.now() - myJoin.getTs() < FRESH_JOIN_MS;
        const markHandled = (): void => {
            handled.add(space.roomId);
            writeJSON(HANDLED_KEY, [...handled].slice(-500));
        };
        if (!fresh || client.getRoom(announcements)?.getMyMembership() === KnownMembership.Join) {
            markHandled();
            return;
        }
        pending.add(space.roomId);
        joinAnnouncements(client, space)
            .then(markHandled)
            .catch((e) => logger.warn("psst: joining the announcements channel failed", e))
            .finally(() => pending.delete(space.roomId));
    };

    const onMyMembership = (room: Room, membership: string): void => {
        if (membership === KnownMembership.Join) consider(room);
    };
    // the community state can arrive after the membership (e.g. joining by an invite)
    const onStateEvent = (ev: MatrixEvent): void => {
        if (ev.getType() !== "eu.macet.psst.community") return;
        const room = client.getRoom(ev.getRoomId());
        if (room) consider(room);
    };
    client.on(RoomEvent.MyMembership, onMyMembership);
    client.on(RoomStateEvent.Events, onStateEvent);
    return () => {
        client.removeListener(RoomEvent.MyMembership, onMyMembership);
        client.removeListener(RoomStateEvent.Events, onStateEvent);
    };
}
