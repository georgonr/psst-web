/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";

import { shouldLeavePttRoom } from "./walkieList";

const PTT = "!ptt:psst.pro";

describe("PTT-room membership is kept (R-2701-UX, A0.4)", () => {
    it("stays while the parent is joined and points to this PTT room", () => {
        expect(shouldLeavePttRoom("join", { enabled: true, roomId: PTT }, PTT)).toBe(false);
    });

    it("leaves when the user left or was banned from the parent", () => {
        expect(shouldLeavePttRoom("leave", { enabled: true, roomId: PTT }, PTT)).toBe(true);
        expect(shouldLeavePttRoom("ban", null, PTT)).toBe(true);
    });

    it("leaves when the parent turned the walkie-talkie off, or moved it to another PTT room", () => {
        expect(shouldLeavePttRoom("join", { enabled: false }, PTT)).toBe(true);
        expect(shouldLeavePttRoom("join", { enabled: true, roomId: "!other:psst.pro" }, PTT)).toBe(true);
    });

    it("keeps it when unsure: parent unknown, invited, or its state not there", () => {
        expect(shouldLeavePttRoom("unknown", null, PTT)).toBe(false);
        expect(shouldLeavePttRoom("invite", { enabled: false }, PTT)).toBe(false);
        expect(shouldLeavePttRoom("join", null, PTT)).toBe(false);
    });
});
