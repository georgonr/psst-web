/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useMemo, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";

import { _t } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import DialogButtons from "../../components/views/elements/DialogButtons";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import Spinner from "../../components/views/elements/Spinner";
import Modal from "../../Modal";
import SdkConfig from "../../SdkConfig";
import DMRoomMap from "../../utils/DMRoomMap";
import { HistoryClearError, type RedactionProgress, psstHistoryService } from "./historyService";
import { type RedactionScope } from "./historyMarker";

interface Props {
    room: Room;
    onFinished: () => void;
}

type Phase =
    | { kind: "choose" }
    | { kind: "confirmEveryone" }
    | { kind: "working"; progress: RedactionProgress | null }
    | { kind: "doneOnlyMe" }
    | { kind: "doneEveryone"; progress: RedactionProgress }
    | { kind: "error"; message: string };

function partnerName(room: Room): string | null {
    const userId = DMRoomMap.shared()?.getUserIdForRoomId(room.roomId);
    if (!userId) return null;
    return room.getMember(userId)?.name ?? userId;
}

function everyoneText(scope: RedactionScope, partner: string | null): string {
    if (!scope.ownMessages) return _t("psst_history|everyone_not_allowed");
    switch (scope.others.kind) {
        case "included":
            return _t("psst_history|everyone_both", { name: partner ?? "" });
        case "notPermitted":
            return _t("psst_history|everyone_only_mine_dm", {
                name: partner ?? "",
                ownLevel: scope.others.ownLevel,
                requiredLevel: scope.others.requiredLevel,
            });
        case "notOneToOne":
            return _t("psst_history|everyone_only_mine_group");
    }
}

function progressText(p: RedactionProgress | null): string {
    if (!p) return _t("psst_history|working");
    switch (p.phase) {
        case "scanning":
            return _t("psst_history|progress_scanning", { events: p.seen });
        case "waiting":
            return _t("psst_history|progress_waiting", { seconds: p.waitSeconds ?? 1 });
        case "redacting":
        case "finished":
            return _t("psst_history|progress_redacting", { done: p.done + p.failed, total: p.total });
    }
}

/** PSST (R-2612, L2-18): "Clear history" — only for me / also for the other side; the chat stays. */
export default function ClearHistoryDialog({ room, onFinished }: Props): JSX.Element {
    const brand = SdkConfig.get().brand;
    const service = psstHistoryService;
    const partner = useMemo(() => partnerName(room), [room]);
    const scope = useMemo(() => service?.scopeFor(room) ?? null, [service, room]);
    const [phase, setPhase] = useState<Phase>({ kind: "choose" });

    const fail = (e: unknown): void => {
        const message =
            e instanceof HistoryClearError && e.kind === "server"
                ? _t("psst_history|error_server", { reason: e.message })
                : _t("psst_history|error_offline");
        setPhase({ kind: "error", message });
    };

    const onOnlyMe = async (): Promise<void> => {
        if (!service) return;
        setPhase({ kind: "working", progress: null });
        try {
            await service.clearForMe(room.roomId);
            setPhase({ kind: "doneOnlyMe" });
        } catch (e) {
            fail(e);
        }
    };

    const onEveryone = async (): Promise<void> => {
        if (!service || !scope) return;
        setPhase({ kind: "working", progress: null });
        try {
            const result = await service.clearForEveryone(room, scope, (progress) =>
                setPhase({ kind: "working", progress }),
            );
            setPhase({ kind: "doneEveryone", progress: result });
        } catch (e) {
            fail(e);
        }
    };

    const title = partner
        ? _t("psst_history|title_dm", { name: partner })
        : _t("psst_history|title_room", { name: room.name });

    let body: JSX.Element;
    switch (phase.kind) {
        case "choose":
            body = (
                <>
                    <p>{_t("psst_history|keeps")}</p>
                    <div className="psst_ClearHistory_option">
                        <AccessibleButton kind="primary" onClick={onOnlyMe} disabled={!service}>
                            {_t("psst_history|only_me")}
                        </AccessibleButton>
                        <p className="psst_hint">{_t("psst_history|only_me_detail", { brand })}</p>
                    </div>
                    <div className="psst_ClearHistory_option">
                        <AccessibleButton
                            kind="danger"
                            onClick={() => setPhase({ kind: "confirmEveryone" })}
                            disabled={!service || !scope?.ownMessages}
                        >
                            {_t("psst_history|everyone")}
                        </AccessibleButton>
                        {scope && <p className="psst_hint">{everyoneText(scope, partner)}</p>}
                    </div>
                    <p className="psst_hint">{_t("psst_history|local_footer", { brand })}</p>
                    <p className="psst_hint">{_t("psst_history|leave_hint")}</p>
                    <DialogButtons
                        primaryButton={_t("psst_history|cancel")}
                        onPrimaryButtonClick={onFinished}
                        hasCancel={false}
                    />
                </>
            );
            break;
        case "confirmEveryone":
            body = (
                <>
                    <h3>{_t("psst_history|confirm_everyone_title")}</h3>
                    <p>
                        {scope?.others.kind === "included"
                            ? _t("psst_history|confirm_everyone_both", { name: partner ?? "" })
                            : _t("psst_history|confirm_everyone_mine")}
                    </p>
                    <DialogButtons
                        primaryButton={_t("psst_history|confirm_everyone_action")}
                        primaryButtonClass="danger"
                        onPrimaryButtonClick={onEveryone}
                        cancelButton={_t("psst_history|cancel")}
                        onCancel={() => setPhase({ kind: "choose" })}
                    />
                </>
            );
            break;
        case "working":
            body = (
                <>
                    <Spinner />
                    <p>{progressText(phase.progress)}</p>
                    <p className="psst_hint">{_t("psst_history|working_footer", { brand })}</p>
                    <DialogButtons
                        primaryButton={_t("psst_history|hide")}
                        onPrimaryButtonClick={onFinished}
                        hasCancel={false}
                    />
                </>
            );
            break;
        case "doneOnlyMe":
        case "doneEveryone":
            body = (
                <>
                    <h3>{_t("psst_history|done_title")}</h3>
                    {phase.kind === "doneOnlyMe" ? (
                        <p>{_t("psst_history|done_only_me")}</p>
                    ) : (
                        <>
                            <p>{_t("psst_history|done_everyone", { number: phase.progress.done })}</p>
                            {phase.progress.failed > 0 && (
                                <p>{_t("psst_history|done_failed", { number: phase.progress.failed })}</p>
                            )}
                        </>
                    )}
                    <p className="psst_hint">{_t("psst_history|done_footer")}</p>
                    <DialogButtons
                        primaryButton={_t("psst_history|close")}
                        onPrimaryButtonClick={onFinished}
                        hasCancel={false}
                    />
                </>
            );
            break;
        case "error":
            body = (
                <>
                    <h3>{_t("psst_history|error_title")}</h3>
                    <p>{phase.message}</p>
                    <DialogButtons
                        primaryButton={_t("psst_history|close")}
                        onPrimaryButtonClick={onFinished}
                        hasCancel={false}
                    />
                </>
            );
            break;
    }

    return (
        <BaseDialog className="psst_ClearHistoryDialog" title={title} onFinished={onFinished} fixedWidth={false}>
            {body}
        </BaseDialog>
    );
}

export function openClearHistoryDialog(room: Room): void {
    Modal.createDialog(ClearHistoryDialog, { room });
}
