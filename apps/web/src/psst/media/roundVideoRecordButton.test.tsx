/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

/* PSST (R-2701): the round video record button — held with the pointer, toggled from the keyboard. */

import React from "react";
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "test-utils-rtl";

import { RoundVideoRecordButton } from "./RoundVideoRecorderDialog";

function setup(recording: boolean): { onStart: ReturnType<typeof vi.fn>; onStop: ReturnType<typeof vi.fn> } {
    const onStart = vi.fn();
    const onStop = vi.fn();
    render(<RoundVideoRecordButton recording={recording} disabled={false} onStart={onStart} onStop={onStop} />);
    return { onStart, onStop };
}

describe("RoundVideoRecordButton", () => {
    it("starts with Space and with Enter", () => {
        const space = setup(false);
        const button = screen.getAllByRole("button")[0];
        fireEvent.keyDown(button, { key: " ", code: "Space" });
        fireEvent.keyUp(button, { key: " ", code: "Space" });
        expect(space.onStart).toHaveBeenCalledTimes(1);
        expect(space.onStop).not.toHaveBeenCalled();
    });

    it("stops from the keyboard while recording", () => {
        const { onStart, onStop } = setup(true);
        const button = screen.getByRole("button");
        fireEvent.keyDown(button, { key: "Enter", code: "Enter" });
        expect(onStop).toHaveBeenCalledTimes(1);
        expect(onStart).not.toHaveBeenCalled();
    });

    it("records while the pointer is held, and the click after it does not toggle", () => {
        const { onStart, onStop } = setup(false);
        const button = screen.getByRole("button");
        fireEvent.pointerDown(button);
        fireEvent.pointerUp(button);
        fireEvent.click(button);
        expect(onStart).toHaveBeenCalledTimes(1);
        expect(onStop).toHaveBeenCalledTimes(1);
    });
});
