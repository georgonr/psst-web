/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A0.5): the live status of a walkie-talkie without being connected to it —
 *  - who is connected: users with a current (non-expired) MatrixRTC membership in the PTT room, read through the
 *    js-sdk's MatrixRTC session (the same as the call stack);
 *  - who speaks: the floor holder of `PttFloorModel` over the floor events of the PTT room's live timeline (or the
 *    session's view while connected to it).
 * Only for PTT rooms the user has joined; others show no live status, only „Pripojiť“.
 */

import { useEffect, useState } from "react";
import {
    ClientEvent,
    type MatrixClient,
    type MatrixEvent,
    MatrixEventEvent,
    type Room,
    RoomEvent,
    RoomStateEvent,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { MatrixRTCSessionManagerEvents } from "matrix-js-sdk/src/matrixrtc";

import { parsePttFloor, PSST_PTT_FLOOR_TYPE } from "./pttCodec";
import { PttFloorModel } from "./pttFloor";
import { activePttRoomIdOf } from "./pttRooms";
import { PsstPttSession, PTT_UPDATE } from "./pttSession";
import { orderConnected } from "./walkieList";

export interface PttLiveStatus {
    /** I have joined the PTT room (otherwise nothing else is known). */
    joined: boolean;
    /** Connected users (speaker first), unique. */
    connected: string[];
    speakerId: string | null;
    /** I am connected to this walkie-talkie through this client. */
    meConnected: boolean;
}

const NONE: PttLiveStatus = { joined: false, connected: [], speakerId: null, meConnected: false };

/** Floor events are looked for only this far back in the live timeline. */
const FLOOR_SCAN = 60;

export function pttLiveStatus(client: MatrixClient, parent: Room, now = Date.now()): PttLiveStatus {
    const pttRoomId = activePttRoomIdOf(parent);
    const pttRoom = pttRoomId ? client.getRoom(pttRoomId) : null;
    const session = PsstPttSession.instance;
    const view = session.view;
    const meConnected =
        view.phase === "connected" && view.parentRoomId === parent.roomId && view.pttRoomId === pttRoomId;
    if (!pttRoom || pttRoom.getMyMembership() !== KnownMembership.Join) return { ...NONE, meConnected };
    const members = client.matrixRTC.getRoomSession(pttRoom).memberships.map((m) => m.sender ?? m.userId);
    if (meConnected && !members.includes(client.getSafeUserId())) members.unshift(client.getSafeUserId());
    let speakerId: string | null;
    if (meConnected) {
        speakerId = view.holderId;
    } else {
        const floor = new PttFloorModel();
        const events = pttRoom.getLiveTimeline().getEvents();
        for (const ev of events.slice(-FLOOR_SCAN)) {
            if (ev.getType() !== PSST_PTT_FLOOR_TYPE) continue;
            const content = parsePttFloor(ev.getContent());
            const sender = ev.getSender();
            if (content && sender) floor.apply({ sender, action: content.action, seq: content.seq, ts: ev.getTs() });
        }
        speakerId = floor.holder(now, (userId) => members.includes(userId))?.userId ?? null;
    }
    return { joined: true, connected: orderConnected(members, speakerId), speakerId, meConnected };
}

/** Re-renders on anything that may change the live status of walkie-talkies (and every second, for expiry). */
export function useWalkieTick(client: MatrixClient): number {
    const [tick, setTick] = useState(0);
    useEffect(() => {
        let pending: number | undefined;
        const bump = (): void => {
            if (pending !== undefined) return;
            pending = window.setTimeout(() => {
                pending = undefined;
                setTick((t) => t + 1);
            }, 150);
        };
        const onEvent = (ev: MatrixEvent): void => {
            const type = ev.getType();
            if (type === PSST_PTT_FLOOR_TYPE || type.startsWith("eu.macet.psst.") || type === "m.room.encrypted")
                bump();
        };
        const session = PsstPttSession.instance;
        client.on(RoomEvent.Timeline, onEvent);
        client.on(MatrixEventEvent.Decrypted, onEvent);
        client.on(RoomStateEvent.Events, bump);
        client.on(RoomEvent.MyMembership, bump);
        client.on(ClientEvent.Room, bump);
        client.on(RoomEvent.Name, bump);
        client.matrixRTC.on(MatrixRTCSessionManagerEvents.SessionStarted, bump);
        client.matrixRTC.on(MatrixRTCSessionManagerEvents.SessionEnded, bump);
        session.on(PTT_UPDATE, bump);
        const interval = window.setInterval(bump, 1000);
        return () => {
            window.clearTimeout(pending);
            window.clearInterval(interval);
            client.off(RoomEvent.Timeline, onEvent);
            client.off(MatrixEventEvent.Decrypted, onEvent);
            client.off(RoomStateEvent.Events, bump);
            client.off(RoomEvent.MyMembership, bump);
            client.off(ClientEvent.Room, bump);
            client.off(RoomEvent.Name, bump);
            client.matrixRTC.off(MatrixRTCSessionManagerEvents.SessionStarted, bump);
            client.matrixRTC.off(MatrixRTCSessionManagerEvents.SessionEnded, bump);
            session.off(PTT_UPDATE, bump);
        };
    }, [client]);
    return tick;
}
