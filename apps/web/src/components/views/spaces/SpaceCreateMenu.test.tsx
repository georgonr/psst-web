/*
Copyright 2024 New Vector Ltd.
Copyright 2022 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect, beforeEach, afterEach, type MockedObject } from "vitest";
import React from "react";
import { render, cleanup } from "test-utils-rtl";
import {
    HistoryVisibility,
    MatrixError,
    type MatrixClient,
    Preset,
    RoomType,
    Visibility,
} from "matrix-js-sdk/src/matrix";
import userEvent from "@testing-library/user-event";
import {
    getMockClientWithEventEmitter,
    mockClientMethodsRooms,
    mockClientMethodsServer,
    mockClientMethodsUser,
    withClientContextRenderOptions,
} from "test-utils";

import * as createRoomModule from "../../../createRoom";
import SpaceCreateMenu, { createSpace } from "./SpaceCreateMenu";

describe("<SpaceCreateMenu />", () => {
    let client: MockedObject<MatrixClient>;

    beforeEach(() => {
        client = getMockClientWithEventEmitter({
            ...mockClientMethodsUser(),
            ...mockClientMethodsServer(),
            ...mockClientMethodsRooms(),
            createRoom: vi.fn(),
            getRoomIdForAlias: vi.fn().mockImplementation(async () => {
                throw new MatrixError({ errcode: "M_NOT_FOUND", error: "Test says no alias found" }, 404);
            }),
        });
    });

    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    it("should render", async () => {
        const { asFragment } = render(<SpaceCreateMenu onFinished={vi.fn()} />, withClientContextRenderOptions(client));
        expect(asFragment()).toMatchSnapshot();
    });

    // PSST (R-2701): the menu creates a psst community (space + announcements channel + eu.macet.psst.community)
    it("should create a community open to anyone with the link", async () => {
        const onFinished = vi.fn();
        client.createRoom
            .mockResolvedValueOnce({ room_id: "!space:server" })
            .mockResolvedValueOnce({ room_id: "!ann:server" })
            .mockResolvedValueOnce({ room_id: "!disc:server" });
        client.sendStateEvent = vi.fn().mockResolvedValue({ event_id: "$state" });
        const { getByText, getByLabelText } = render(
            <SpaceCreateMenu onFinished={onFinished} />,
            withClientContextRenderOptions(client),
        );
        await userEvent.click(getByText("Anyone with the link"));
        await userEvent.type(getByLabelText("Name"), "My Name");
        await userEvent.type(getByLabelText("Description"), "A description");
        await userEvent.click(getByText("Create"));
        expect(onFinished).toHaveBeenCalledTimes(1);
        const userId = client.getSafeUserId();
        expect(client.createRoom).toHaveBeenNthCalledWith(1, {
            creation_content: { type: "m.space" },
            name: "My Name",
            topic: "A description",
            preset: "private_chat",
            visibility: "private",
            initial_state: [
                { type: "m.room.join_rules", state_key: "", content: { join_rule: "public" } },
                { type: "m.room.history_visibility", state_key: "", content: { history_visibility: "shared" } },
            ],
            power_level_content_override: {
                events_default: 100,
                state_default: 100,
                invite: 0,
                kick: 100,
                ban: 100,
                redact: 100,
                users: { [userId]: 100 },
            },
        });
        // the announcements channel is restricted to the space
        const channelOptions = client.createRoom.mock.calls[1][0];
        expect(channelOptions.name).toBe("Announcements");
        expect(channelOptions.initial_state).toContainEqual({
            type: "m.room.join_rules",
            state_key: "",
            content: { join_rule: "restricted", allow: [{ type: "m.room_membership", room_id: "!space:server" }] },
        });
        const server = userId.split(":")[1];
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            "!space:server",
            "m.space.child",
            { via: [server], order: "0", suggested: true },
            "!ann:server",
        );
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            "!ann:server",
            "m.space.parent",
            { canonical: true, via: [server] },
            "!space:server",
        );
        expect(client.sendStateEvent).toHaveBeenCalledWith(
            "!space:server",
            "eu.macet.psst.community",
            { announcements: "!ann:server", version: 1 },
            "",
        );
    });

    it("should create a community with join on approval", async () => {
        const onFinished = vi.fn();
        client.createRoom.mockResolvedValue({ room_id: "!space:server" });
        client.sendStateEvent = vi.fn().mockResolvedValue({ event_id: "$state" });
        const { getByText, getByLabelText } = render(
            <SpaceCreateMenu onFinished={onFinished} />,
            withClientContextRenderOptions(client),
        );
        await userEvent.click(getByText("Join on approval"));
        await userEvent.type(getByLabelText("Name"), "My Name");
        await userEvent.click(getByText("Create"));
        expect(onFinished).toHaveBeenCalledTimes(1);
        const options = client.createRoom.mock.calls[0][0];
        expect(options.initial_state?.[0]).toEqual({
            type: "m.room.join_rules",
            state_key: "",
            content: { join_rule: "knock" },
        });
        expect(options.power_level_content_override?.invite).toBe(100);
        expect(options.topic).toBeUndefined();
    });

    it("should pass name and topic at the top level when creating a space", async () => {
        const createRoomSpy = vi.spyOn(createRoomModule, "default").mockResolvedValue("!room:id");
        client.doesServerSupportUnstableFeature.mockResolvedValue(false);

        await createSpace(client, "My Name", true, "#my-namefoobar:server", "A description");

        expect(createRoomSpy).toHaveBeenCalledWith(client, {
            name: "My Name",
            topic: "A description",
            createOpts: {
                preset: Preset.PublicChat,
                visibility: Visibility.Private,
                power_level_content_override: {
                    events_default: 100,
                    invite: 0,
                },
                room_alias_name: "my-namefoobar",
            },
            avatar: undefined,
            roomType: RoomType.Space,
            historyVisibility: HistoryVisibility.WorldReadable,
            spinner: false,
            encryption: false,
            andView: true,
            inlineErrors: true,
        });

        expect(createRoomSpy.mock.calls[0][1]?.createOpts).not.toHaveProperty("name");
        expect(createRoomSpy.mock.calls[0][1]?.createOpts).not.toHaveProperty("topic");
    });
});
