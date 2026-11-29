/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "test-utils-rtl";
import { EventType, MatrixEvent, PendingEventOrdering, Room } from "matrix-js-sdk/src/matrix";
import { Form } from "@vector-im/compound-web";

import { stubClient } from "test-utils";
import MessageContextMenu from "../../components/views/context_menus/MessageContextMenu";
import { ScopedRoomContextProvider } from "../../contexts/ScopedRoomContext.tsx";
import { type RoomContextType } from "../../contexts/RoomContext";
import MatrixClientContext from "../../contexts/MatrixClientContext";
import { PSST_NO_FORWARD_EVENT_TYPE } from "./noForward";
import { PsstNoForwardSettings } from "./PsstNoForwardSettings";
import { canSaveToSaved, saveEventToSaved } from "./saveToSaved";
import { PsstOrganizeStore } from "./PsstOrganizeStore";

const ROOM_ID = "!room:psst.pro";
const ME = "@me:psst.pro";

describe("no forwarding in the UI", () => {
    let client: ReturnType<typeof stubClient>;
    let room: Room;

    beforeEach(() => {
        client = stubClient();
        client.getUserId = vi.fn().mockReturnValue(ME);
        client.getSafeUserId = vi.fn().mockReturnValue(ME);
        room = new Room(ROOM_ID, client, ME, { pendingEventOrdering: PendingEventOrdering.Detached });
        client.getRoom = vi.fn((id: string) => (id === ROOM_ID ? room : null)) as never;
    });

    const setNoForward = (enabled: boolean): void => {
        room.currentState.setStateEvents([
            new MatrixEvent({
                type: PSST_NO_FORWARD_EVENT_TYPE,
                state_key: "",
                room_id: ROOM_ID,
                sender: ME,
                event_id: `$nf${Math.random()}`,
                content: { enabled },
            }),
        ]);
    };

    const message = (): MatrixEvent => {
        const ev = new MatrixEvent({
            type: EventType.RoomMessage,
            room_id: ROOM_ID,
            sender: "@anna:psst.pro",
            event_id: "$m",
            origin_server_ts: 1_764_331_200_000,
            content: { msgtype: "m.text", body: "hello" },
        });
        ev.setStatus(null);
        return ev;
    };

    const renderMenu = (ev: MatrixEvent) =>
        render(
            <ScopedRoomContextProvider {...({ canReact: true, canSendMessages: true } as RoomContextType)}>
                <MessageContextMenu mxEvent={ev} onFinished={vi.fn()} link="https://psst.pro/r/x" />
            </ScopedRoomContextProvider>,
        );

    it("offers Forward, Copy link and Save to Saved normally", () => {
        renderMenu(message());
        expect(screen.queryByLabelText("Forward")).not.toBeNull();
        expect(screen.queryByLabelText("Copy link")).not.toBeNull();
        expect(screen.queryByLabelText("Save to Saved")).not.toBeNull();
    });

    it("hides forward, share, copy link and Save to Saved when no-forwarding is on", () => {
        setNoForward(true);
        renderMenu(message());
        expect(screen.queryByLabelText("Forward")).toBeNull();
        expect(screen.queryByLabelText("Copy link")).toBeNull();
        expect(screen.queryByLabelText("Share")).toBeNull();
        expect(screen.queryByLabelText("Save to Saved")).toBeNull();
        expect(screen.getByText("Forwarding, copying and saving are turned off in this chat.")).toBeTruthy();
        expect(canSaveToSaved(client, message())).toBe(false);
    });

    it("shows the setting with its truthful explanation, read-only for members", () => {
        vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(false);
        render(
            <MatrixClientContext.Provider value={client}>
                <Form.Root>
                    <PsstNoForwardSettings room={room} />
                </Form.Root>
            </MatrixClientContext.Provider>,
        );
        expect(screen.getByText(/other Matrix apps ignore it/)).toBeTruthy();
        expect(screen.getByText("Only admins of this chat can change it.")).toBeTruthy();
    });

    it("lets admins turn it on", async () => {
        vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(true);
        render(
            <MatrixClientContext.Provider value={client}>
                <Form.Root>
                    <PsstNoForwardSettings room={room} />
                </Form.Root>
            </MatrixClientContext.Provider>,
        );
        fireEvent.click(screen.getByRole("switch"));
        await waitFor(() =>
            expect(client.sendStateEvent).toHaveBeenCalledWith(
                ROOM_ID,
                PSST_NO_FORWARD_EVENT_TYPE,
                { enabled: true },
                "",
            ),
        );
    });

    it("saves a text message as a quote into the Saved room", async () => {
        vi.spyOn(PsstOrganizeStore.instance, "resolveSavedRoom").mockResolvedValue("!saved:psst.pro");
        expect(await saveEventToSaved(client, message())).toBe(true);
        const [roomId, type, content] = (client.sendEvent as ReturnType<typeof vi.fn>).mock.calls[0];
        expect(roomId).toBe("!saved:psst.pro");
        expect(type).toBe(EventType.RoomMessage);
        expect(content.body).toMatch(/^> hello\n\n— anna|^> hello\n\n— @anna:psst.pro/);
        expect(content["eu.macet.psst.saved_from"]).toMatchObject({ room_id: ROOM_ID, event_id: "$m" });
    });

    it("re-sends media with the same content and adds a notice", async () => {
        vi.spyOn(PsstOrganizeStore.instance, "resolveSavedRoom").mockResolvedValue("!saved:psst.pro");
        const image = new MatrixEvent({
            type: EventType.RoomMessage,
            room_id: ROOM_ID,
            sender: "@anna:psst.pro",
            event_id: "$img",
            content: { msgtype: "m.image", body: "a.jpg", file: { url: "mxc://x/y" } },
        });
        image.setStatus(null);
        expect(await saveEventToSaved(client, image)).toBe(true);
        const calls = (client.sendEvent as ReturnType<typeof vi.fn>).mock.calls;
        expect(calls[0]).toEqual([
            "!saved:psst.pro",
            EventType.RoomMessage,
            { msgtype: "m.image", body: "a.jpg", file: { url: "mxc://x/y" } },
        ]);
        expect(calls[1][2].msgtype).toBe("m.notice");
        expect(calls[1][2].body).toMatch(/^↑ /);
    });
});
