/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

// PSST (R-2612): regression tests for the cross-platform QA failures — dialogs opened through Modal.createDialog
// (outside MatrixClientContext) and results read from the dialog's `finished` promise, not from an onFinished prop.

import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "test-utils-rtl";
import { Room, User } from "matrix-js-sdk/src/matrix";

import { stubClient } from "test-utils";
import Modal from "../Modal";
import { PsstChannelCreateDialog } from "./rooms/PsstChannelCreateDialog";
import { PsstChecklistDialog } from "./content/PsstChecklistDialog";
import { ScheduledMessagesDialog } from "./schedule/ScheduleDialogs";
import { PsstNicknameSection } from "./contacts/PsstNicknameSection";

const engine = vi.hoisted(() => ({
    list: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
    tick: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    sendImmediately: vi.fn(async () => {}),
}));
const nicknameSync = vi.hoisted(() => ({ setNickname: vi.fn(async () => {}) }));

vi.mock("./schedule/psstSchedule", () => ({
    psstScheduleEngine: engine,
    roomEncryption: vi.fn(),
}));
vi.mock("./contacts/psstContacts", () => ({ psstNicknameSync: nicknameSync }));

const ROOM_ID = "!r:psst.pro";

describe("psst dialogs opened through Modal.createDialog", () => {
    let client: ReturnType<typeof stubClient>;

    beforeEach(() => {
        client = stubClient();
        engine.list.mockReset();
        engine.cancel.mockClear();
        nicknameSync.setNickname.mockClear();
    });
    afterEach(async () => {
        Modal.forceCloseAllModals();
    });

    it("New channel renders without a MatrixClientContext", async () => {
        Modal.createDialog(PsstChannelCreateDialog, {});
        expect(await screen.findByRole("dialog")).toBeInTheDocument();
        expect(screen.queryByText(/Unable to load/i)).toBeNull();
    });

    it("New checklist is sent without a MatrixClientContext", async () => {
        const room = new Room(ROOM_ID, client, client.getSafeUserId());
        Modal.createDialog(PsstChecklistDialog, { room });
        expect(await screen.findByRole("dialog")).toBeInTheDocument();
        const textboxes = screen.getAllByRole("textbox");
        fireEvent.change(textboxes[0], { target: { value: "Nákup" } });
        fireEvent.change(textboxes[1], { target: { value: "Mlieko" } });
        fireEvent.change(textboxes[2], { target: { value: "Chlieb" } });
        fireEvent.click(screen.getByRole("button", { name: "Create" }));
        await waitFor(() => expect(client.sendMessage).toHaveBeenCalledWith(ROOM_ID, null, expect.anything()));
        expect(screen.queryByText("The checklist could not be sent.")).toBeNull();
    });

    it("Cancel message cancels the scheduled message after confirmation", async () => {
        engine.list.mockReturnValue([
            {
                id: "s1",
                accountId: client.getSafeUserId(),
                roomId: ROOM_ID,
                roomName: "QA",
                body: "zajtra",
                anchor: Date.now() + 3_600_000,
                repeatRule: "never",
                mode: "device",
                nextIndex: 0,
                serverDelays: [],
                nextServerIndex: 0,
                createdAt: Date.now(),
            },
        ]);
        Modal.createDialog(ScheduledMessagesDialog, {});
        const cancelButtons = await screen.findAllByRole("button", { name: "Cancel message" });
        fireEvent.click(cancelButtons[0]);
        // the confirmation dialog (title and primary button "Cancel message")
        const confirm = await screen.findByRole("dialog", { name: "Cancel message" });
        expect(engine.cancel).not.toHaveBeenCalled();
        fireEvent.click(within(confirm).getByRole("button", { name: "Cancel message" }));
        await waitFor(() => expect(engine.cancel).toHaveBeenCalledWith("s1"));
    });

    it("Edit name → Save stores the custom name", async () => {
        const user = new User("@bob:psst.pro");
        render(<PsstNicknameSection member={user} />);
        fireEvent.click(screen.getByRole("button", { name: "Edit name" }));
        const input = await screen.findByRole("textbox");
        fireEvent.change(input, { target: { value: "Bobik QA" } });
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(nicknameSync.setNickname).toHaveBeenCalledWith("@bob:psst.pro", "Bobik QA"));
    });
});
