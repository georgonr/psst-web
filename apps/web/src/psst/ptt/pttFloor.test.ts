/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect } from "vitest";

import { isTypingTarget, pressOutcome, PttFloorModel, takeWins } from "./pttFloor";

const A = "@anna:psst.pro";
const B = "@boris:psst.pro";
const all = (): boolean => true;

describe("walkie-talkie floor", () => {
    it("the holder is the take without a release", () => {
        const floor = new PttFloorModel();
        expect(floor.holder(0, all)).toBeNull();
        floor.apply({ sender: A, action: "take", seq: 1, ts: 1000 });
        expect(floor.holder(1500, all)?.userId).toBe(A);
        floor.apply({ sender: A, action: "release", seq: 1, ts: 2000 });
        expect(floor.holder(2500, all)).toBeNull();
    });

    it("a release only ends the take with the same seq", () => {
        const floor = new PttFloorModel();
        floor.apply({ sender: A, action: "take", seq: 2, ts: 1000 });
        floor.apply({ sender: A, action: "release", seq: 1, ts: 1100 });
        expect(floor.holder(1200, all)?.userId).toBe(A);
        // a release may come before its take
        floor.apply({ sender: B, action: "release", seq: 5, ts: 900 });
        floor.apply({ sender: B, action: "take", seq: 5, ts: 800 });
        expect(floor.holder(1200, all)?.userId).toBe(A);
    });

    it("the newest take of a user replaces the older one", () => {
        const floor = new PttFloorModel();
        floor.apply({ sender: A, action: "take", seq: 1, ts: 1000 });
        floor.apply({ sender: A, action: "release", seq: 1, ts: 2000 });
        floor.apply({ sender: A, action: "take", seq: 2, ts: 3000 });
        expect(floor.holder(3100, all)).toEqual({ userId: A, seq: 2, ts: 3000 });
        // the remote echo of the same take updates its timestamp
        floor.apply({ sender: A, action: "take", seq: 2, ts: 2990 });
        expect(floor.holder(3100, all)?.ts).toBe(2990);
    });

    it("a take expires after 60 s (plus slack)", () => {
        const floor = new PttFloorModel();
        floor.apply({ sender: A, action: "take", seq: 1, ts: 0 });
        expect(floor.holder(60_000, all)?.userId).toBe(A);
        expect(floor.holder(66_000, all)).toBeNull();
    });

    it("only users with an active RTC membership hold the floor", () => {
        const floor = new PttFloorModel();
        floor.apply({ sender: A, action: "take", seq: 1, ts: 1000 });
        expect(floor.holder(1100, (u) => u !== A)).toBeNull();
    });

    it("overlapping takes: the earliest origin_server_ts wins, ties to the smaller user ID", () => {
        const floor = new PttFloorModel();
        floor.apply({ sender: B, action: "take", seq: 1, ts: 1000 });
        floor.apply({ sender: A, action: "take", seq: 1, ts: 1005 });
        expect(floor.holder(1100, all)?.userId).toBe(B);
        floor.apply({ sender: A, action: "take", seq: 1, ts: 1000 });
        expect(floor.holder(1100, all)?.userId).toBe(A);
        expect(takeWins({ userId: A, seq: 1, ts: 5 }, { userId: B, seq: 1, ts: 5 })).toBe(true);
        expect(takeWins({ userId: B, seq: 1, ts: 4 }, { userId: A, seq: 1, ts: 5 })).toBe(true);
        expect(takeWins({ userId: B, seq: 1, ts: 5 }, { userId: A, seq: 1, ts: 5 })).toBe(false);
    });

    it("pressing transmits when the floor is free or ours, otherwise busy", () => {
        expect(pressOutcome(null, A)).toBe("transmit");
        expect(pressOutcome({ userId: A, seq: 1, ts: 0 }, A)).toBe("transmit");
        expect(pressOutcome({ userId: B, seq: 1, ts: 0 }, A)).toBe("busy");
    });

    it("Space talks only outside text fields", () => {
        const make = (html: string): HTMLElement => {
            const div = document.createElement("div");
            div.innerHTML = html;
            document.body.appendChild(div);
            return div.firstElementChild as HTMLElement;
        };
        expect(isTypingTarget(make("<textarea></textarea>"))).toBe(true);
        expect(isTypingTarget(make("<input type='text'>"))).toBe(true);
        expect(isTypingTarget(make("<input>"))).toBe(true);
        expect(isTypingTarget(make("<input type='checkbox'>"))).toBe(false);
        expect(isTypingTarget(make("<select></select>"))).toBe(true);
        expect(isTypingTarget(make("<div contenteditable='true'><span>x</span></div>").firstElementChild)).toBe(true);
        expect(isTypingTarget(make("<div role='textbox'></div>"))).toBe(true);
        expect(isTypingTarget(make("<button>x</button>"))).toBe(false);
        expect(isTypingTarget(document.body)).toBe(false);
        expect(isTypingTarget(null)).toBe(false);
        expect(isTypingTarget(window)).toBe(false);
    });
});
