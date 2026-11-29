/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-08): checklists on top of js-sdk events — reading the aggregated reactions of a checklist event and
 * toggling the own tick / addition reaction (send, or redact the own reaction), exactly like psst iOS.
 */

import { EventType, type MatrixClient, type MatrixEvent, RelationType, type Relations } from "matrix-js-sdk/src/matrix";

import { aggregateChecklist, decodeChecklist, type PsstChecklistState, type PsstReaction } from "./checklist";

/** The checklist of a message event (latest edit applied), null when it isn't a valid checklist. */
export function checklistOfEvent(ev: MatrixEvent): ReturnType<typeof decodeChecklist> {
    if (ev.isRedacted() || ev.getType() !== EventType.RoomMessage) return null;
    return decodeChecklist(ev.getContent());
}

/** The aggregated reactions (only non-redacted ones) of an annotation relations object. */
export function reactionsFromRelations(relations: Relations | null | undefined): PsstReaction[] {
    const sorted = relations?.getSortedAnnotationsByKey() ?? [];
    return sorted.map(([key, events]) => ({
        key,
        senders: [...events]
            .filter((e) => !e.isRedacted() && !!e.getSender())
            .map((e) => ({ userId: e.getSender()!, ts: e.getTs() })),
    }));
}

export function checklistStateOfEvent(
    ev: MatrixEvent,
    relations: Relations | null | undefined,
): PsstChecklistState | null {
    const checklist = checklistOfEvent(ev);
    const sender = ev.getSender();
    if (!checklist || !sender) return null;
    return aggregateChecklist(checklist, sender, reactionsFromRelations(relations));
}

/** The reaction keys a checklist shows itself (hidden from the reaction row); empty for other events. */
export function hiddenReactionKeys(ev: MatrixEvent, relations: Relations | null | undefined): Set<string> {
    return checklistStateOfEvent(ev, relations)?.consumedReactionKeys ?? new Set();
}

/** The own (not redacted) reaction event with `key`, if any. */
export function ownReaction(
    relations: Relations | null | undefined,
    userId: string,
    key: string,
): MatrixEvent | undefined {
    const mine = relations?.getAnnotationsBySender()?.[userId];
    if (!mine) return undefined;
    return [...mine].find((e) => !e.isRedacted() && e.getRelation()?.key === key);
}

/** Toggles the own reaction `key` on the checklist event: redacts it when present, sends it otherwise. */
export async function toggleChecklistReaction(
    client: MatrixClient,
    ev: MatrixEvent,
    relations: Relations | null | undefined,
    key: string,
): Promise<void> {
    const roomId = ev.getRoomId();
    const eventId = ev.getId();
    if (!roomId || !eventId) return;
    const existing = ownReaction(relations, client.getSafeUserId(), key);
    if (existing?.getId()) {
        await client.redactEvent(roomId, existing.getId()!);
        return;
    }
    await client.sendEvent(roomId, EventType.Reaction, {
        "m.relates_to": { rel_type: RelationType.Annotation, event_id: eventId, key },
    });
}
