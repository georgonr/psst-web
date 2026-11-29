/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "test-utils-rtl";
import { EventType, MatrixEvent, PendingEventOrdering, Relations, RelationType, Room } from "matrix-js-sdk/src/matrix";

import { stubClient } from "test-utils";
import MatrixClientContext from "../../contexts/MatrixClientContext";
import { isPsstChecklistEvent, PsstChecklistBody } from "./PsstChecklistBody";
import { checklistContent } from "./checklist";
import { hiddenReactionKeys } from "./checklistEvents";

const ROOM_ID = "!r:psst.pro";
const ME = "@me:psst.pro";
const AUTHOR = "@author:psst.pro";

function checklistEvent(allowOthers = false): MatrixEvent {
    return new MatrixEvent({
        type: EventType.RoomMessage,
        room_id: ROOM_ID,
        sender: AUTHOR,
        event_id: "$list",
        origin_server_ts: 1000,
        content: checklistContent({
            id: "c",
            title: "Nákup",
            items: [
                { id: "1", text: "Mlieko" },
                { id: "2", text: "Chlieb" },
            ],
            allowOthersToAdd: allowOthers,
        }),
    });
}

function reaction(key: string, sender: string, id: string): MatrixEvent {
    return new MatrixEvent({
        type: EventType.Reaction,
        room_id: ROOM_ID,
        sender,
        event_id: id,
        origin_server_ts: 2000,
        content: { "m.relates_to": { rel_type: RelationType.Annotation, event_id: "$list", key } },
    });
}

describe("<PsstChecklistBody />", () => {
    let client: ReturnType<typeof stubClient>;
    let room: Room;
    let relations: Relations;

    beforeEach(() => {
        client = stubClient();
        client.getSafeUserId = vi.fn().mockReturnValue(ME);
        client.getUserId = vi.fn().mockReturnValue(ME);
        room = new Room(ROOM_ID, client, ME, { pendingEventOrdering: PendingEventOrdering.Detached });
        client.getRoom = vi.fn().mockReturnValue(room);
        vi.spyOn(room.currentState, "maySendEvent").mockReturnValue(true);
        relations = new Relations(RelationType.Annotation, EventType.Reaction, client);
    });

    const renderBody = (ev: MatrixEvent) =>
        render(
            <MatrixClientContext.Provider value={client}>
                <PsstChecklistBody mxEvent={ev} getRelationsForEvent={() => relations} />
            </MatrixClientContext.Provider>,
        );

    it("renders items with ticks and hides the consumed reaction keys", async () => {
        const ev = checklistEvent();
        await relations.addEvent(reaction("✅ Mlieko", "@b:psst.pro", "$t1"));
        await relations.addEvent(reaction("👍", "@b:psst.pro", "$t2"));
        expect(isPsstChecklistEvent(ev)).toBe(true);
        renderBody(ev);
        expect(screen.getByText("📋 Nákup")).toBeTruthy();
        expect(screen.getByText("1/2")).toBeTruthy();
        expect((screen.getByLabelText("Mlieko") as HTMLInputElement).checked).toBe(true);
        expect((screen.getByLabelText("Chlieb") as HTMLInputElement).checked).toBe(false);
        expect([...hiddenReactionKeys(ev, relations)]).toEqual(["✅ Mlieko"]);
    });

    it("ticks with a reaction and unticks by redacting the own reaction", async () => {
        const ev = checklistEvent();
        await relations.addEvent(reaction("✅ Mlieko", ME, "$mine"));
        renderBody(ev);
        fireEvent.click(screen.getByLabelText("Chlieb"));
        await waitFor(() =>
            expect(client.sendEvent).toHaveBeenCalledWith(ROOM_ID, EventType.Reaction, {
                "m.relates_to": { rel_type: "m.annotation", event_id: "$list", key: "✅ Chlieb" },
            }),
        );
        await waitFor(() => expect((screen.getByLabelText("Mlieko") as HTMLInputElement).disabled).toBe(false));
        fireEvent.click(screen.getByLabelText("Mlieko"));
        await waitFor(() => expect(client.redactEvent).toHaveBeenCalledWith(ROOM_ID, "$mine"));
    });

    it("offers adding items only when allowed", () => {
        renderBody(checklistEvent(false));
        expect(screen.queryByText(/Add item/)).toBeNull();
    });

    it("lets others add items when the author allowed it", async () => {
        renderBody(checklistEvent(true));
        fireEvent.click(screen.getByText(/Add item/));
        fireEvent.change(screen.getByLabelText("Item"), { target: { value: " Maslo " } });
        fireEvent.click(screen.getByText("Add"));
        await waitFor(() =>
            expect(client.sendEvent).toHaveBeenCalledWith(ROOM_ID, EventType.Reaction, {
                "m.relates_to": { rel_type: "m.annotation", event_id: "$list", key: "➕ Maslo" },
            }),
        );
    });

    it("falls back to the text body for anything that is not a valid checklist", () => {
        const broken = new MatrixEvent({
            type: EventType.RoomMessage,
            room_id: ROOM_ID,
            sender: AUTHOR,
            event_id: "$b",
            content: { "msgtype": "m.text", "body": "☐ a", "eu.macet.psst.checklist": { id: "x", items: [] } },
        });
        expect(isPsstChecklistEvent(broken)).toBe(false);
        expect(hiddenReactionKeys(broken, relations).size).toBe(0);
    });
});
