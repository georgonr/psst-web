/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { useEffect, useState } from "react";
import {
    type MatrixEvent,
    MatrixEventEvent,
    type Room,
    RoomEvent,
    RoomStateEvent,
    ThreadEvent,
} from "matrix-js-sdk/src/matrix";

import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { type ShowThreadPayload } from "../../dispatcher/payloads/ShowThreadPayload";
import { SDKContextClass } from "../../contexts/SDKContextClass";

/**
 * A counter that changes whenever the room's timeline, threads, relations or state change — for components that
 * derive what they show from the room (topic tabs, channel post summaries).
 */
export function useRoomChangeCounter(room: Room | null | undefined): number {
    const [counter, setCounter] = useState(0);
    useEffect(() => {
        if (!room) return;
        const bump = (): void => setCounter((c) => c + 1);
        const roomEvents = [
            RoomEvent.Timeline,
            RoomEvent.Redaction,
            RoomEvent.LocalEchoUpdated,
            RoomEvent.TimelineReset,
            ThreadEvent.New,
            ThreadEvent.Update,
            ThreadEvent.NewReply,
        ] as const;
        for (const name of roomEvents) room.on(name as RoomEvent.Timeline, bump);
        room.currentState.on(RoomStateEvent.Events, bump);
        // Reactions (relations) arrive as timeline events too; decrypted ones need the decryption signal.
        const onDecrypted = (ev: MatrixEvent): void => {
            if (ev.getRoomId() === room.roomId) bump();
        };
        room.client.on(MatrixEventEvent.Decrypted, onDecrypted);
        return () => {
            for (const name of roomEvents) room.removeListener(name as RoomEvent.Timeline, bump);
            room.currentState.removeListener(RoomStateEvent.Events, bump);
            room.client.removeListener(MatrixEventEvent.Decrypted, onDecrypted);
        };
    }, [room]);
    return counter;
}

/** Opens the thread of `rootEventId` in the current room. */
export function showThreadOf(room: Room, rootEventId: string): boolean {
    const rootEvent: MatrixEvent | undefined =
        room.findEventById(rootEventId) ?? room.getThread(rootEventId)?.rootEvent ?? undefined;
    if (!rootEvent) return false;
    dis.dispatch<ShowThreadPayload>({ action: Action.ShowThread, rootEvent, push: false });
    return true;
}

/** Views another room and then opens one of its threads (once the room is shown and the root is known). */
export function viewRoomAndThread(room: Room, rootEventId: string): void {
    dis.dispatch<ViewRoomPayload>({
        action: Action.ViewRoom,
        room_id: room.roomId,
        event_id: rootEventId,
        highlighted: true,
        metricsTrigger: undefined,
    });
    let tries = 0;
    const attempt = (): void => {
        tries++;
        const shown = SDKContextClass.instance.roomViewStore.getRoomId() === room.roomId;
        if (shown && showThreadOf(room, rootEventId)) return;
        if (tries < 40) window.setTimeout(attempt, 100);
    };
    window.setTimeout(attempt, 50);
}
