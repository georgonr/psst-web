/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "test-utils-rtl";
import { MatrixEvent, Room, RoomMember } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { Form } from "@vector-im/compound-web";

import { stubClient } from "test-utils";
import MatrixClientContext from "../../contexts/MatrixClientContext";
import DMRoomMap from "../../utils/DMRoomMap";
import { PsstPttBar } from "./PsstPttBar";
import { PsstPttSettings } from "./PsstPttSettings";
import { PsstPttSession } from "./pttSession";

const ROOM_ID = "!group:psst.pro";
const PTT = "!ptt:psst.pro";
const ME = "@me:psst.pro";

describe("walkie-talkie UI", () => {
    let client: ReturnType<typeof stubClient>;
    let room: Room;

    beforeEach(() => {
        client = stubClient();
        client.getUserId = vi.fn().mockReturnValue(ME);
        client.getSafeUserId = vi.fn().mockReturnValue(ME);
        room = new Room(ROOM_ID, client, ME);
        vi.spyOn(room, "getMyMembership").mockReturnValue(KnownMembership.Join);
        client.getRoom = vi.fn((id: string) => (id === ROOM_ID ? room : null)) as never;
        DMRoomMap.makeShared(client);
    });

    const setPtt = (content: object): void => {
        room.currentState.setStateEvents([
            new MatrixEvent({
                type: "eu.macet.psst.ptt",
                state_key: "",
                room_id: ROOM_ID,
                sender: ME,
                event_id: `$ptt${Math.random()}`,
                content,
            }),
        ]);
    };

    const meWithLevel = (level: number): RoomMember => {
        const member = new RoomMember(ROOM_ID, ME);
        member.powerLevel = level;
        return member;
    };

    const renderBar = (): void => {
        render(
            <MatrixClientContext.Provider value={client}>
                <PsstPttBar room={room} />
            </MatrixClientContext.Provider>,
        );
    };

    it("shows no bar while the walkie-talkie is off", () => {
        setPtt({ enabled: false, version: 1 });
        renderBar();
        expect(screen.queryByTestId("psst-ptt-bar")).toBeNull();
    });

    it("shows the bar with Join when it is on, and joins on a tap", () => {
        setPtt({ enabled: true, room_id: PTT, version: 1 });
        const join = vi.spyOn(PsstPttSession.instance, "join").mockResolvedValue();
        renderBar();
        expect(screen.getByText(/Walkie-talkie/)).toBeTruthy();
        expect(screen.getByText("Works while this window is open.")).toBeTruthy();
        fireEvent.click(screen.getByTestId("psst-ptt-join"));
        expect(join).toHaveBeenCalledWith(client, room);
    });

    it("lets admins turn it on in the settings", async () => {
        vi.spyOn(room.currentState, "maySendStateEvent").mockReturnValue(true);
        vi.spyOn(room, "getMember").mockReturnValue(meWithLevel(100));
        vi.mocked(client.createRoom).mockResolvedValue({ room_id: PTT });
        render(
            <MatrixClientContext.Provider value={client}>
                <Form.Root>
                    <PsstPttSettings room={room} />
                </Form.Root>
            </MatrixClientContext.Provider>,
        );
        fireEvent.click(screen.getByRole("switch"));
        await waitFor(() =>
            expect(client.sendStateEvent).toHaveBeenCalledWith(
                ROOM_ID,
                "eu.macet.psst.ptt",
                { enabled: true, room_id: PTT, version: 1 },
                "",
            ),
        );
    });

    it("is read-only for members", () => {
        vi.spyOn(room, "getMember").mockReturnValue(meWithLevel(0));
        render(
            <MatrixClientContext.Provider value={client}>
                <Form.Root>
                    <PsstPttSettings room={room} />
                </Form.Root>
            </MatrixClientContext.Provider>,
        );
        expect(screen.getByText("Only admins can turn the walkie-talkie on or off.")).toBeTruthy();
        expect((screen.getByRole("switch") as HTMLInputElement).disabled).toBe(true);
    });
});
