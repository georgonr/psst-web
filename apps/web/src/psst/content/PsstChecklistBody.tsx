/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useCallback, useEffect, useMemo, useState } from "react";
import {
    EventType,
    MatrixEventEvent,
    type MatrixEvent,
    RelationType,
    type Relations,
    RelationsEvent,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import { type IBodyProps } from "../../components/views/messages/IBodyProps";
import { TextualBodyFactory } from "../../components/views/messages/TextualBodyFactory";
import { useMatrixClientContext } from "../../contexts/MatrixClientContext";
import StyledCheckbox from "../../components/views/elements/StyledCheckbox";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import Modal from "../../Modal";
import ErrorDialog from "../../components/views/dialogs/ErrorDialog";
import { formatDate } from "../../DateUtils";
import {
    addReactionKey,
    canAddToChecklist,
    doneCount,
    isItemDone,
    type PsstChecklistItemState,
    tickKey,
} from "./checklist";
import { checklistOfEvent, checklistStateOfEvent, toggleChecklistReaction } from "./checklistEvents";

/** Whether the event should render as a psst checklist (used by MessageEvent). */
export function isPsstChecklistEvent(ev: MatrixEvent): boolean {
    return checklistOfEvent(ev) !== null;
}

function useAnnotations(
    mxEvent: MatrixEvent,
    getRelationsForEvent: IBodyProps["getRelationsForEvent"],
): Relations | null | undefined {
    const get = useCallback(
        () =>
            mxEvent.getId()
                ? getRelationsForEvent?.(mxEvent.getId()!, RelationType.Annotation, EventType.Reaction)
                : undefined,
        [mxEvent, getRelationsForEvent],
    );
    const [relations, setRelations] = useState(get);
    const [, setVersion] = useState(0);

    useEffect(() => {
        setRelations(get());
        const onCreated = (relationType: string, eventType: string): void => {
            if (relationType === RelationType.Annotation && eventType === EventType.Reaction) setRelations(get());
        };
        mxEvent.on(MatrixEventEvent.RelationsCreated, onCreated);
        return () => {
            mxEvent.removeListener(MatrixEventEvent.RelationsCreated, onCreated);
        };
    }, [mxEvent, get]);

    useEffect(() => {
        if (!relations) return;
        const bump = (): void => setVersion((v) => v + 1);
        relations.on(RelationsEvent.Add, bump);
        relations.on(RelationsEvent.Remove, bump);
        relations.on(RelationsEvent.Redaction, bump);
        return () => {
            relations.removeListener(RelationsEvent.Add, bump);
            relations.removeListener(RelationsEvent.Remove, bump);
            relations.removeListener(RelationsEvent.Redaction, bump);
        };
    }, [relations]);

    return relations;
}

/**
 * PSST (R-2612, L2-08): renders a checklist message with checkboxes. Ticking toggles the own "✅ text" reaction,
 * "Add item" sends "➕ text" (author always, others only when allowed). Anything that is not a valid checklist — or an
 * edit in progress — falls back to the normal text body.
 */
export function PsstChecklistBody(props: IBodyProps): JSX.Element {
    const { mxEvent, getRelationsForEvent } = props;
    const client = useMatrixClientContext();
    const relations = useAnnotations(mxEvent, getRelationsForEvent);
    const state = checklistStateOfEvent(mxEvent, relations);
    const [adding, setAdding] = useState(false);
    const [newItem, setNewItem] = useState("");
    const [busy, setBusy] = useState(false);
    const me = client.getSafeUserId();
    const room = client.getRoom(mxEvent.getRoomId());
    const canReact = !!room?.currentState.maySendEvent(EventType.Reaction, me) && !props.inhibitInteraction;

    const names = useMemo(() => (userId: string) => room?.getMember(userId)?.name ?? userId, [room]);

    if (!state || props.editState) return <TextualBodyFactory {...props} />;

    const toggle = async (key: string): Promise<void> => {
        setBusy(true);
        try {
            await toggleChecklistReaction(client, mxEvent, relations, key);
        } catch (e) {
            logger.warn("psst: checklist reaction failed", e);
            Modal.createDialog(ErrorDialog, {
                title: _t("common|error"),
                description: _t("psst_checklist|reaction_failed"),
            });
        } finally {
            setBusy(false);
        }
    };

    const addKey = addReactionKey(state, newItem, me);
    const onAdd = async (ev: { preventDefault(): void }): Promise<void> => {
        ev.preventDefault();
        if (!addKey) return;
        await toggle(addKey);
        setNewItem("");
        setAdding(false);
    };

    const detail = (item: PsstChecklistItemState): string | undefined => {
        const parts: string[] = [];
        if (item.ticks.length > 0) {
            const who = [...new Set(item.ticks.map((t) => names(t.userId)))].join(", ");
            const last = item.ticks[item.ticks.length - 1];
            parts.push(_t("psst_checklist|ticked_by", { names: who, date: formatDate(new Date(last.ts)) }));
        }
        if (item.addedBy) parts.push(_t("psst_checklist|added_by", { name: names(item.addedBy) }));
        return parts.length > 0 ? parts.join(" · ") : undefined;
    };

    const title = state.checklist.title || _t("psst_checklist|untitled");
    const canAdd = canReact && canAddToChecklist(state, me);

    return (
        <div className="mx_PsstChecklist" data-testid="psst-checklist">
            <div className="mx_PsstChecklist_header">
                <span className="mx_PsstChecklist_title">📋 {title}</span>
                <span className="mx_PsstChecklist_progress">
                    {_t("psst_checklist|progress", { done: doneCount(state), total: state.items.length })}
                </span>
            </div>
            <ul className="mx_PsstChecklist_items">
                {state.items.map((item) => {
                    const info = detail(item);
                    return (
                        <li key={item.id} className="mx_PsstChecklist_item">
                            <StyledCheckbox
                                checked={isItemDone(item)}
                                disabled={!canReact || busy}
                                onChange={() => void toggle(tickKey(item.text))}
                                aria-label={item.text}
                            >
                                <span className={isItemDone(item) ? "mx_PsstChecklist_done" : undefined}>
                                    {item.text}
                                </span>
                            </StyledCheckbox>
                            {info && <div className="mx_PsstChecklist_detail">{info}</div>}
                        </li>
                    );
                })}
            </ul>
            {canAdd &&
                (adding ? (
                    <form className="mx_PsstChecklist_addForm" onSubmit={(ev) => void onAdd(ev)}>
                        <input
                            className="mx_PsstChecklist_addInput"
                            autoFocus
                            value={newItem}
                            maxLength={200}
                            placeholder={_t("psst_checklist|item_placeholder")}
                            aria-label={_t("psst_checklist|item_placeholder")}
                            onChange={(ev) => setNewItem(ev.target.value)}
                        />
                        <AccessibleButton kind="primary_sm" onClick={(ev) => void onAdd(ev)} disabled={!addKey || busy}>
                            {_t("psst_checklist|add")}
                        </AccessibleButton>
                        <AccessibleButton kind="link_sm" onClick={() => setAdding(false)}>
                            {_t("action|cancel")}
                        </AccessibleButton>
                    </form>
                ) : (
                    <AccessibleButton kind="link_inline" onClick={() => setAdding(true)}>
                        + {_t("psst_checklist|add_item")}
                    </AccessibleButton>
                ))}
        </div>
    );
}
