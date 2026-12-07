/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, F): keeps the Element Call widget of the walkie-talkie mounted while connected — in a 1 px hidden
 * tile, so the call UI is never shown — and makes holding Space talk while the group of the walkie-talkie is open and
 * the focus is not in a text field. Mounted once in LoggedInView.
 */

import React, { type JSX, useCallback, useEffect, useState } from "react";

import AppTile from "../../components/views/elements/AppTile";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import { isTypingTarget } from "./pttFloor";
import { disconnectOtherCalls, PsstPttSession, PTT_UPDATE } from "./pttSession";
import { PsstWalkieNav } from "./walkieNav";

/** The walkie-talkie state; re-renders on every session update (also when only the call changed). */
export function usePttView(): PsstPttSession["view"] {
    const session = PsstPttSession.instance;
    const [, setTick] = useState(0);
    useEffect(() => {
        const onUpdate = (): void => setTick((t) => t + 1);
        session.on(PTT_UPDATE, onUpdate);
        return () => {
            session.off(PTT_UPDATE, onUpdate);
        };
    }, [session]);
    return session.view;
}

function isSpace(ev: KeyboardEvent): boolean {
    return (ev.code === "Space" || ev.key === " ") && !ev.ctrlKey && !ev.metaKey && !ev.altKey;
}

/**
 * Space = talk, only while connected, viewing the walkie-talkie's group (or its Walkie-talkie screen), and not typing.
 */
function usePttSpaceKey(): void {
    useEffect(() => {
        const session = PsstPttSession.instance;
        let holding = false;
        const applies = (ev: KeyboardEvent): boolean => {
            const view = session.view;
            if (view.phase !== "connected" || !isSpace(ev) || isTypingTarget(ev.target)) return false;
            // PSST (R-2701-UX, A3): also anywhere on the Walkie-talkie screen of this walkie-talkie
            const nav = PsstWalkieNav.instance;
            if (nav.active && nav.roomId === view.parentRoomId) return true;
            return SDKContextClass.instance.roomViewStore.getRoomId() === view.parentRoomId;
        };
        const onKeyDown = (ev: KeyboardEvent): void => {
            if (!applies(ev)) return;
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.repeat || holding) return;
            holding = true;
            session.press();
        };
        const onKeyUp = (ev: KeyboardEvent): void => {
            if (!holding || !isSpace(ev)) return;
            ev.preventDefault();
            ev.stopPropagation();
            holding = false;
            session.release();
        };
        const onBlur = (): void => {
            if (!holding) return;
            holding = false;
            session.release();
        };
        window.addEventListener("keydown", onKeyDown, true);
        window.addEventListener("keyup", onKeyUp, true);
        window.addEventListener("blur", onBlur);
        return () => {
            window.removeEventListener("keydown", onKeyDown, true);
            window.removeEventListener("keyup", onKeyUp, true);
            window.removeEventListener("blur", onBlur);
        };
    }, []);
}

export function PsstPttHost(): JSX.Element | null {
    const client = useMatrixClientContext();
    usePttView();
    usePttSpaceKey();
    const session = PsstPttSession.instance;
    const call = session.call;
    const room = session.pttRoom;
    const stickyPromise = useCallback(async () => {
        if (call) await disconnectOtherCalls(call.roomId);
    }, [call]);

    if (!call || !room) return null;
    return (
        <div className="mx_PsstPttHost" aria-hidden={true} data-testid="psst-ptt-host">
            <AppTile
                key={call.widget.id}
                app={call.widget}
                room={room}
                userId={client.getSafeUserId()}
                creatorUserId={call.widget.creatorUserId}
                waitForIframeLoad={call.widget.waitForIframeLoad}
                showMenubar={false}
                showTitle={false}
                showPopout={false}
                showLayoutButtons={false}
                userWidget={false}
                pointerEvents="none"
                stickyPromise={stickyPromise}
            />
        </div>
    );
}
