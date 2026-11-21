/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen } from "test-utils-rtl";
import { flushPromises, stubClient } from "test-utils";
import { MatrixEvent, Room } from "matrix-js-sdk/src/matrix";
import { Form } from "@vector-im/compound-web";

import { PsstRoomPrivacySettings } from "./PsstRoomPrivacySettings";
import MatrixClientContext from "../../../../../contexts/MatrixClientContext";

describe("<PsstRoomPrivacySettings />", () => {
    const roomId = "!room:psst.pro";
    const userId = "@alice:psst.pro";
    let client: ReturnType<typeof stubClient>;
    let room: Room;

    const getComponent = () =>
        render(<PsstRoomPrivacySettings room={room} />, {
            wrapper: ({ children }) => (
                <MatrixClientContext.Provider value={client}>
                    <Form.Root>{children}</Form.Root>
                </MatrixClientContext.Provider>
            ),
        });

    beforeEach(() => {
        client = stubClient();
        room = new Room(roomId, client, userId);
    });

    afterEach(() => {
        window.electron = undefined;
    });

    it("sends m.room.retention for the chosen time", async () => {
        vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(true);
        getComponent();

        expect(screen.getByText("Disappearing messages")).toBeInTheDocument();
        expect(screen.getByLabelText("Off")).toBeChecked();
        fireEvent.click(screen.getByLabelText("1 day"));
        expect(client.sendStateEvent).toHaveBeenCalledWith(roomId, "m.room.retention", { max_lifetime: 86400000 }, "");

        await flushPromises();
        fireEvent.click(screen.getByRole("switch", { name: "Screen protection" }));
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            roomId,
            "eu.macet.psst.screen_protection",
            { enabled: true },
            "",
        );
        // in a browser the truthful notice is shown
        expect(
            screen.getByText("In this browser psst can't block screenshots or screen recording."),
        ).toBeInTheDocument();
    });

    it("shows a value set by another client and is read-only without permission", () => {
        vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(false);
        room.currentState.setStateEvents([
            new MatrixEvent({
                type: "m.room.retention",
                state_key: "",
                sender: userId,
                room_id: roomId,
                content: { max_lifetime: 2 * 86400000 },
            }),
        ]);
        getComponent();

        expect(screen.getByLabelText("Custom (2d)")).toBeChecked();
        expect(screen.getByLabelText("1 day")).toBeDisabled();
        expect(screen.getByRole("switch", { name: "Screen protection" })).toBeDisabled();
        expect(screen.getAllByText("Only members who may change this chat's settings can change this.")).toHaveLength(
            2,
        );
    });

    it("has no browser notice in psst desktop", () => {
        window.electron = {} as any;
        vi.spyOn(room.currentState, "mayClientSendStateEvent").mockReturnValue(true);
        getComponent();
        expect(screen.queryByText("In this browser psst can't block screenshots or screen recording.")).toBeNull();
    });
});
