/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A2, A3): the Walkie-talkie screen in the main area —
 *  - the list of my walkie-talkies (who is connected, who speaks, a dot when I am connected; pending invites with
 *    Accept / Decline; the empty state with „+ Nová vysielačka“);
 *  - one walkie-talkie: the room switcher, „Rozhovor“, the big „Drž a hovor“ button (hold it, or hold Space anywhere
 *    on this screen unless typing — see `PsstPttHost`), the state line, the connected people, „Odpojiť“, and for admins
 *    the link to its settings. A room with the marker whose setup did not finish is finished here (A0.3).
 */

import React, { type JSX, useEffect, useRef, useState } from "react";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";
import { Menu, MenuItem } from "@vector-im/compound-web";
import { ChevronDownIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../languageHandler";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import { useEventEmitterState } from "../../hooks/useEventEmitter";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import RoomAvatar from "../../components/views/avatars/RoomAvatar";
import MemberAvatar from "../../components/views/avatars/MemberAvatar";
import Modal from "../../Modal";
import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { RoomSettingsTab } from "../../components/views/dialogs/RoomSettingsDialog-tab";
import { PsstNicknameStore } from "../contacts/nicknameStore";
import { PsstHelpMoreLink } from "../help/PsstHelp";
import { activePttRoomIdOf, canChangePtt } from "./pttRooms";
import { PsstPttSession } from "./pttSession";
import { usePttView } from "./PsstPttHost";
import { pttLiveStatus, type PttLiveStatus, useWalkieTick } from "./pttStatus";
import { PsstWalkieCreateDialog } from "./PsstWalkieCreateDialog";
import { PsstWalkieIcon } from "./PsstWalkieIcon";
import { PsstWalkieNav, viewWalkie, WALKIE_NAV_UPDATE } from "./walkieNav";
import { canFinishWalkieSetup, finishWalkieSetup, walkieNeedsSetup, walkieRooms } from "./walkieRooms";
import { sortWalkies, type WalkieSortable } from "./walkieList";

/** The name shown for a user: my custom name for them, else their display name in the room, else the ID. */
export function walkieUserName(client: MatrixClient, room: Room | null, userId: string): string {
    if (userId === client.getUserId()) return _t("psst_ptt|you");
    return PsstNicknameStore.instance.nickname(userId) ?? room?.getMember(userId)?.name ?? userId;
}

interface WalkieRow extends WalkieSortable {
    room: Room;
    status: PttLiveStatus;
}

function walkieRows(client: MatrixClient): WalkieRow[] {
    return sortWalkies(
        walkieRooms(client).map((room) => {
            const status = pttLiveStatus(client, room);
            const invite = room.getMyMembership() === KnownMembership.Invite;
            return {
                room,
                status,
                roomId: room.roomId,
                name: room.name,
                meConnected: status.meConnected,
                connectedCount: status.connected.length,
                lastActivityTs: room.getLastActiveTimestamp() > 0 ? room.getLastActiveTimestamp() : 0,
                invite,
            };
        }),
    );
}

/** The subtitle of a row / the state under the title: who speaks, who is connected. */
function statusLine(client: MatrixClient, room: Room, status: PttLiveStatus): { text: string; speaking: boolean } {
    if (status.speakerId) {
        const name = status.speakerId === client.getUserId() ? null : walkieUserName(client, room, status.speakerId);
        return {
            text: name ? _t("psst_ptt|state_speaking", { name }) : _t("psst_ptt|state_transmitting"),
            speaking: true,
        };
    }
    if (status.connected.length === 0) return { text: _t("psst_ptt|nobody_connected"), speaking: false };
    const names = status.connected.map((id) => walkieUserName(client, room, id)).join(", ");
    return { text: _t("psst_ptt|connected_list", { names }), speaking: false };
}

function openNewWalkie(): void {
    Modal.createDialog(PsstWalkieCreateDialog, {});
}

export function PsstWalkieView(): JSX.Element {
    const client = useMatrixClientContext();
    const roomId = useEventEmitterState(PsstWalkieNav.instance, WALKIE_NAV_UPDATE, () => PsstWalkieNav.instance.roomId);
    useWalkieTick(client);
    usePttView();
    const room = roomId ? client.getRoom(roomId) : null;
    return (
        <main className="mx_PsstWalkieView" data-testid="psst-walkie-view">
            {roomId ? <WalkieRoomScreen client={client} room={room} roomId={roomId} /> : <WalkieList client={client} />}
        </main>
    );
}

function WalkieList({ client }: { client: MatrixClient }): JSX.Element {
    const rows = walkieRows(client);
    return (
        <div className="mx_PsstWalkieList">
            <header className="mx_PsstWalkieView_header">
                <PsstWalkieIcon className="mx_PsstWalkieView_headerIcon" />
                <h2 className="mx_PsstWalkieView_title">{_t("psst_ptt|title")}</h2>
                {rows.length > 0 && (
                    <AccessibleButton kind="primary" onClick={openNewWalkie} data-testid="psst-walkie-new">
                        {_t("psst_ptt|new_walkie")}
                    </AccessibleButton>
                )}
            </header>
            {rows.length === 0 ? (
                <div className="mx_PsstWalkieList_empty" data-testid="psst-walkie-empty">
                    <PsstWalkieIcon className="mx_PsstWalkieList_emptyIcon" />
                    <p>{_t("psst_ptt|empty")}</p>
                    <AccessibleButton kind="primary" onClick={openNewWalkie} data-testid="psst-walkie-new">
                        {_t("psst_ptt|new_walkie")}
                    </AccessibleButton>
                    <PsstHelpMoreLink topic="walkie-talkie" />
                </div>
            ) : (
                <ul className="mx_PsstWalkieList_rows" aria-label={_t("psst_ptt|title")}>
                    {rows.map((row) => (
                        <WalkieListRow key={row.roomId} client={client} row={row} />
                    ))}
                </ul>
            )}
        </div>
    );
}

function WalkieListRow({ client, row }: { client: MatrixClient; row: WalkieRow }): JSX.Element {
    const { room, status } = row;
    const [busy, setBusy] = useState(false);
    let subtitle: JSX.Element;
    if (row.invite) {
        const act = async (accept: boolean): Promise<void> => {
            setBusy(true);
            try {
                if (accept) {
                    await client.joinRoom(room.roomId);
                    viewWalkie(room.roomId);
                } else {
                    await client.leave(room.roomId);
                }
            } catch (e) {
                logger.warn("psst walkie: answering the invite failed", e);
            } finally {
                setBusy(false);
            }
        };
        subtitle = (
            <span className="mx_PsstWalkieList_invite">
                <span className="mx_PsstWalkieList_subtitle">{_t("psst_ptt|invite_label")}</span>
                <AccessibleButton kind="primary_sm" disabled={busy} onClick={() => void act(true)}>
                    {_t("action|accept")}
                </AccessibleButton>
                <AccessibleButton kind="primary_outline" disabled={busy} onClick={() => void act(false)}>
                    {_t("action|decline")}
                </AccessibleButton>
            </span>
        );
    } else if (!status.joined) {
        subtitle = <span className="mx_PsstWalkieList_subtitle">{_t("psst_ptt|state_not_connected")}</span>;
    } else {
        const line = statusLine(client, room, status);
        subtitle = (
            <span
                className={"mx_PsstWalkieList_subtitle" + (line.speaking ? " mx_PsstWalkieList_speaking" : "")}
                data-testid="psst-walkie-row-status"
            >
                {line.text}
            </span>
        );
    }
    return (
        <li className="mx_PsstWalkieList_row" data-testid="psst-walkie-row">
            <AccessibleButton
                className="mx_PsstWalkieList_open"
                onClick={() => viewWalkie(room.roomId)}
                aria-label={room.name}
                disabled={row.invite}
            >
                <RoomAvatar room={room} size="40px" />
                {status.meConnected && <span className="mx_PsstWalkieList_dot" title={_t("psst_ptt|me_connected")} />}
            </AccessibleButton>
            <div className="mx_PsstWalkieList_text">
                <AccessibleButton
                    kind="link_inline"
                    className="mx_PsstWalkieList_name"
                    onClick={() => viewWalkie(room.roomId)}
                    disabled={row.invite}
                >
                    {room.name}
                </AccessibleButton>
                {subtitle}
            </div>
            {!row.invite && !status.meConnected && (
                <AccessibleButton
                    kind="primary_outline"
                    onClick={() => {
                        viewWalkie(room.roomId);
                        void PsstPttSession.instance.join(client, room);
                    }}
                    data-testid="psst-walkie-row-connect"
                >
                    {_t("psst_ptt|connect")}
                </AccessibleButton>
            )}
        </li>
    );
}

function WalkieSwitcher({ client, room }: { client: MatrixClient; room: Room }): JSX.Element {
    const [open, setOpen] = useState(false);
    const rows = walkieRows(client).filter((r) => !r.invite);
    const trigger = (
        <button type="button" className="mx_PsstWalkieRoom_switcher" aria-label={_t("psst_ptt|switcher_label")}>
            <RoomAvatar room={room} size="32px" />
            <span className="mx_PsstWalkieRoom_name">{room.name}</span>
            <ChevronDownIcon width="20px" height="20px" />
        </button>
    );
    return (
        <Menu
            open={open}
            onOpenChange={setOpen}
            title={_t("psst_ptt|switcher_label")}
            showTitle={false}
            trigger={trigger}
            align="start"
        >
            {rows.map((r) => (
                <MenuItem key={r.roomId} label={r.room.name} onSelect={() => viewWalkie(r.roomId)} />
            ))}
            <MenuItem label={_t("psst_ptt|back_to_list")} onSelect={() => viewWalkie(null)} />
        </Menu>
    );
}

function WalkieRoomScreen({
    client,
    room,
    roomId,
}: {
    client: MatrixClient;
    room: Room | null;
    roomId: string;
}): JSX.Element {
    const view = PsstPttSession.instance.view;
    const [setup, setSetup] = useState<"idle" | "running" | "failed">("idle");
    const tried = useRef<string | null>(null);
    const needsSetup = !!room && walkieNeedsSetup(room);
    const mayFinish = !!room && needsSetup && canFinishWalkieSetup(client, room);

    // A0.3: the marker without `eu.macet.psst.ptt` — the creator / an admin finishes the setup when opening it.
    useEffect(() => {
        if (!room || !mayFinish || tried.current === room.roomId) return;
        tried.current = room.roomId;
        setSetup("running");
        void finishWalkieSetup(client, room).then((ok) => setSetup(ok ? "idle" : "failed"));
    }, [client, room, mayFinish]);

    const back = (
        <AccessibleButton kind="link_inline" className="mx_PsstWalkieRoom_back" onClick={() => viewWalkie(null)}>
            ← {_t("psst_ptt|back_to_list")}
        </AccessibleButton>
    );
    if (
        !room ||
        (room.getMyMembership() !== KnownMembership.Join && room.getMyMembership() !== KnownMembership.Invite)
    ) {
        return (
            <div className="mx_PsstWalkieRoom">
                {back}
                <p className="mx_PsstWalkieRoom_notice">{_t("psst_ptt|not_available")}</p>
            </div>
        );
    }

    const pttRoomId = activePttRoomIdOf(room);
    const status = pttLiveStatus(client, room);
    const mine = view.parentRoomId === room.roomId && view.pttRoomId === pttRoomId && pttRoomId !== null;
    const phase = mine ? view.phase : "idle";
    const me = client.getUserId();
    const session = PsstPttSession.instance;

    let state: string;
    let stateClass = "";
    if (!pttRoomId && !needsSetup) {
        // PSST (R-2701-UX QA): turned off by an admin — not "waiting for its creator to finish the setup".
        state = _t("psst_ptt|state_off");
    } else if (!pttRoomId) {
        state =
            setup === "running"
                ? _t("psst_ptt|setup_pending")
                : setup === "failed"
                  ? _t("psst_ptt|setup_failed")
                  : _t("psst_ptt|setup_waiting");
    } else if (phase === "joining") {
        state = _t("psst_ptt|joining");
    } else if (phase === "error") {
        state = view.error === "unsupported" ? _t("psst_ptt|error_unsupported") : _t("psst_ptt|error_join");
        stateClass = " mx_PsstWalkieRoom_state_error";
    } else if (phase !== "connected") {
        state = _t("psst_ptt|state_not_connected");
    } else if (view.transmitting) {
        state = _t("psst_ptt|state_transmitting");
        stateClass = " mx_PsstWalkieRoom_state_me";
    } else if (view.holderId && view.holderId !== me) {
        state = _t("psst_ptt|state_speaking", { name: walkieUserName(client, room, view.holderId) });
        stateClass = " mx_PsstWalkieRoom_state_other";
    } else {
        state = _t("psst_ptt|state_free");
    }

    const onPointerDown = (ev: React.PointerEvent): void => {
        if (ev.button !== 0) return;
        (ev.currentTarget as HTMLElement).setPointerCapture?.(ev.pointerId);
        session.press();
    };
    const onPointerUp = (): void => session.release();
    const connected = phase === "connected";
    const speakerId = connected ? view.holderId : status.speakerId;
    const people = connected || status.joined ? status.connected : [];

    return (
        <div className="mx_PsstWalkieRoom" data-testid="psst-walkie-room">
            <div className="mx_PsstWalkieRoom_top">
                {back}
                <WalkieSwitcher client={client} room={room} />
                <AccessibleButton
                    kind="primary_outline"
                    onClick={() =>
                        dis.dispatch<ViewRoomPayload>({
                            action: Action.ViewRoom,
                            room_id: room.roomId,
                            metricsTrigger: undefined,
                        })
                    }
                    data-testid="psst-walkie-chat"
                >
                    {_t("psst_ptt|chat")}
                </AccessibleButton>
            </div>

            {room.getMyMembership() === KnownMembership.Invite ? (
                <div className="mx_PsstWalkieRoom_middle">
                    <p className="mx_PsstWalkieRoom_notice">{_t("psst_ptt|invite_label")}</p>
                    <AccessibleButton
                        kind="primary"
                        onClick={() => void client.joinRoom(room.roomId).catch((e) => logger.warn("psst walkie", e))}
                    >
                        {_t("action|accept")}
                    </AccessibleButton>
                </div>
            ) : (
                <div className="mx_PsstWalkieRoom_middle">
                    <p
                        className={"mx_PsstWalkieRoom_state" + stateClass}
                        role="status"
                        aria-live="polite"
                        data-testid="psst-walkie-state"
                    >
                        {state}
                    </p>
                    {connected ? (
                        <button
                            type="button"
                            className={
                                "mx_PsstWalkieRoom_talk" +
                                (view.transmitting ? " mx_PsstWalkieRoom_talk_live" : "") +
                                (view.holderId && view.holderId !== me ? " mx_PsstWalkieRoom_talk_other" : "") +
                                (view.busy && !view.transmitting ? " mx_PsstWalkieRoom_talk_busy" : "")
                            }
                            aria-pressed={view.transmitting}
                            title={_t("psst_ptt|space_hint")}
                            onPointerDown={onPointerDown}
                            onPointerUp={onPointerUp}
                            onPointerCancel={onPointerUp}
                            onLostPointerCapture={onPointerUp}
                            onContextMenu={(ev) => ev.preventDefault()}
                            data-testid="psst-walkie-talk"
                        >
                            <PsstWalkieIcon className="mx_PsstWalkieRoom_talkIcon" />
                            <span>{_t("psst_ptt|hold_to_talk")}</span>
                        </button>
                    ) : (
                        <AccessibleButton
                            kind="primary"
                            className="mx_PsstWalkieRoom_connect"
                            disabled={!pttRoomId || phase === "joining"}
                            onClick={() => void session.join(client, room)}
                            data-testid="psst-walkie-connect"
                        >
                            {phase === "joining" ? _t("psst_ptt|joining") : _t("psst_ptt|connect")}
                        </AccessibleButton>
                    )}
                    {connected && <p className="mx_PsstHint">{_t("psst_ptt|space_hint")}</p>}
                </div>
            )}

            {pttRoomId && (
                <section className="mx_PsstWalkieRoom_people" aria-label={_t("psst_ptt|connected_people")}>
                    <h3>{_t("psst_ptt|connected_people")}</h3>
                    {!status.joined && !connected ? (
                        <p className="mx_PsstHint">{_t("psst_ptt|no_live_status")}</p>
                    ) : people.length === 0 ? (
                        <p className="mx_PsstHint">{_t("psst_ptt|nobody_connected")}</p>
                    ) : (
                        <ul>
                            {people.map((userId) => (
                                <li
                                    key={userId}
                                    className={
                                        "mx_PsstWalkieRoom_person" +
                                        (userId === speakerId ? " mx_PsstWalkieRoom_person_speaking" : "")
                                    }
                                >
                                    <MemberAvatar
                                        member={room.getMember(userId)}
                                        fallbackUserId={userId}
                                        size="32px"
                                        hideTitle
                                    />
                                    <span>{walkieUserName(client, room, userId)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            )}

            <div className="mx_PsstWalkieRoom_bottom">
                {connected && (
                    <AccessibleButton
                        kind="danger_outline"
                        onClick={() => void session.leave()}
                        data-testid="psst-walkie-disconnect"
                    >
                        {_t("psst_ptt|leave")}
                    </AccessibleButton>
                )}
                {canChangePtt(room, client) && (
                    <AccessibleButton
                        kind="link_inline"
                        onClick={() =>
                            dis.dispatch({
                                action: "open_room_settings",
                                room_id: room.roomId,
                                initial_tab_id: RoomSettingsTab.Voip,
                            })
                        }
                    >
                        {_t("psst_ptt|settings_link")}
                    </AccessibleButton>
                )}
            </div>
        </div>
    );
}
