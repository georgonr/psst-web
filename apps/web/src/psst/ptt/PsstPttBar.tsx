/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, F): the "Vysielačka / Walkie-talkie" bar above the timeline of a group or channel whose admins turned
 * the walkie-talkie on: join, hold to talk (button or Space), who is speaking, disconnect.
 */

import React, { type JSX } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";

import { _t } from "../../languageHandler";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import { activePttRoomIdOf, canHavePtt } from "./pttRooms";
import { PsstPttSession } from "./pttSession";
import { usePttView } from "./PsstPttHost";

export function PsstPttBar({ room }: { room: Room }): JSX.Element | null {
    const client = useMatrixClientContext();
    const view = usePttView();
    const session = PsstPttSession.instance;
    if (room.getMyMembership() !== KnownMembership.Join || !canHavePtt(room)) return null;
    const pttRoomId = activePttRoomIdOf(room);
    if (!pttRoomId) return null;

    const mine = view.parentRoomId === room.roomId && view.pttRoomId === pttRoomId;
    const phase = mine ? view.phase : "idle";
    const me = client.getUserId();

    let status: string;
    if (phase === "joining") status = _t("psst_ptt|joining");
    else if (phase === "error")
        status = view.error === "unsupported" ? _t("psst_ptt|error_unsupported") : _t("psst_ptt|error_join");
    else if (phase !== "connected") status = _t("psst_ptt|works_while_open");
    else if (view.transmitting) status = _t("psst_ptt|transmitting");
    else if (view.holderId && view.holderId !== me)
        status = _t("psst_ptt|speaking", { name: session.displayName(view.holderId) });
    else status = _t("psst_ptt|free");

    const onPointerDown = (ev: React.PointerEvent): void => {
        if (ev.button !== 0) return;
        (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
        session.press();
    };
    const onPointerUp = (): void => session.release();

    return (
        <div
            className={"mx_PsstRoomBanner mx_PsstPttBar" + (view.transmitting && mine ? " mx_PsstPttBar_live" : "")}
            data-testid="psst-ptt-bar"
        >
            <span className="mx_PsstRoomBanner_title">📻 {_t("psst_ptt|title")}</span>
            <span className="mx_PsstRoomBanner_text" role="status" aria-live="polite" data-testid="psst-ptt-status">
                {status}
            </span>
            {phase === "connected" ? (
                <>
                    <button
                        type="button"
                        className={
                            "mx_PsstPttBar_talk" +
                            (view.transmitting ? " mx_PsstPttBar_talk_live" : "") +
                            (view.busy && !view.transmitting ? " mx_PsstPttBar_talk_busy" : "")
                        }
                        aria-pressed={view.transmitting}
                        title={_t("psst_ptt|talk_hint")}
                        onPointerDown={onPointerDown}
                        onPointerUp={onPointerUp}
                        onPointerCancel={onPointerUp}
                        onLostPointerCapture={onPointerUp}
                        onContextMenu={(ev) => ev.preventDefault()}
                        data-testid="psst-ptt-talk"
                    >
                        🎙 {_t("psst_ptt|talk")}
                    </button>
                    <AccessibleButton kind="link_inline" onClick={() => void session.leave()}>
                        {_t("psst_ptt|leave")}
                    </AccessibleButton>
                </>
            ) : (
                <AccessibleButton
                    kind="link_inline"
                    disabled={phase === "joining"}
                    onClick={() => void session.join(client, room)}
                    data-testid="psst-ptt-join"
                >
                    {phase === "joining" ? _t("psst_ptt|joining") : _t("psst_ptt|join")}
                </AccessibleButton>
            )}
        </div>
    );
}
