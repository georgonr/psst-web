/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

/* PSST (R-2701): round video inline player and the recording support check. */

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { EventType, type MatrixClient, MatrixEvent, MsgType, type Room } from "matrix-js-sdk/src/matrix";
import { act, fireEvent, render, screen, waitFor } from "test-utils-rtl";

import {
    formatClock,
    ringDashOffset,
    roundVideoDurationSeconds,
    roundVideoProgress,
    roundVideoRecordingSupport,
    type RoundVideoRecordingEnvironment,
} from "./roundVideo";
import { getMockClientWithEventEmitter, mockClientMethodsServer, mockClientMethodsUser } from "test-utils";
import MatrixClientContext from "../../contexts/MatrixClientContext";
import { type MediaEventHelper } from "../../utils/MediaEventHelper";
import { VideoBodyFactory } from "../../components/views/messages/MBodyFactory";

const env = (over: Partial<RoundVideoRecordingEnvironment> = {}): RoundVideoRecordingEnvironment => ({
    hasGetUserMedia: true,
    hasMediaRecorder: true,
    hasCanvasCapture: true,
    isTypeSupported: () => true,
    ...over,
});

describe("PSST (R-2701) round video recording support", () => {
    it("records MP4 / H.264 where the browser can (Chrome, Safari, Electron)", () => {
        expect(roundVideoRecordingSupport(env())).toEqual({
            supported: true,
            mimeType: "video/mp4;codecs=avc1.4d401e,mp4a.40.2",
        });
        // Safari 14.1 only answers the plain type
        expect(roundVideoRecordingSupport(env({ isTypeSupported: (t) => t === "video/mp4" }))).toEqual({
            supported: true,
            mimeType: "video/mp4",
        });
    });

    it("explains why it can't record", () => {
        expect(roundVideoRecordingSupport(env({ hasGetUserMedia: false }))).toEqual({
            supported: false,
            blocker: "no_camera",
        });
        expect(roundVideoRecordingSupport(env({ hasMediaRecorder: false }))).toEqual({
            supported: false,
            blocker: "no_recorder",
        });
        expect(roundVideoRecordingSupport(env({ hasCanvasCapture: false }))).toEqual({
            supported: false,
            blocker: "no_crop",
        });
        // Firefox: WebM only (iOS can't play it), so no recording
        const firefox = (t: string): boolean => t.startsWith("video/webm");
        expect(roundVideoRecordingSupport(env({ isTypeSupported: firefox }))).toEqual({
            supported: false,
            blocker: "no_mp4",
        });
        expect(
            roundVideoRecordingSupport(
                env({
                    isTypeSupported: () => {
                        throw new Error("x");
                    },
                }),
            ),
        ).toEqual({ supported: false, blocker: "no_mp4" });
    });
});

describe("PSST (R-2701) round video progress", () => {
    it("falls back to info.duration when the element has no finite duration (fragmented MP4)", () => {
        expect(roundVideoDurationSeconds(12.5, 9000)).toBe(12.5);
        expect(roundVideoDurationSeconds(Infinity, 9000)).toBe(9);
        expect(roundVideoDurationSeconds(NaN, 9000)).toBe(9);
        expect(roundVideoDurationSeconds(undefined, "9000")).toBe(0);
        expect(roundVideoDurationSeconds(0, undefined)).toBe(0);
    });

    it("computes the ring", () => {
        expect(roundVideoProgress(0, 10)).toBe(0);
        expect(roundVideoProgress(2.5, 10)).toBe(0.25);
        expect(roundVideoProgress(12, 10)).toBe(1);
        expect(roundVideoProgress(3, 0)).toBe(0);
        expect(roundVideoProgress(NaN, 10)).toBe(0);
        expect(ringDashOffset(0, 100)).toBe(100);
        expect(ringDashOffset(0.25, 100)).toBe(75);
        expect(ringDashOffset(1, 100)).toBe(0);
        expect(ringDashOffset(2, 100)).toBe(0);
        expect(ringDashOffset(NaN, 100)).toBe(100);
    });

    it("formats the remaining time", () => {
        expect(formatClock(0)).toBe("0:00");
        expect(formatClock(6.2)).toBe("0:07");
        expect(formatClock(60)).toBe("1:00");
        expect(formatClock(-3)).toBe("0:00");
    });
});

describe("PSST (R-2701) round video inline player", () => {
    let cli: MatrixClient;

    beforeEach(() => {
        cli = getMockClientWithEventEmitter({
            ...mockClientMethodsUser("@me:server"),
            ...mockClientMethodsServer(),
            getRoom: vi.fn(),
        });
    });

    const roundEvent = (extra: Record<string, unknown> = {}): MatrixEvent =>
        new MatrixEvent({
            room_id: "!room:server",
            sender: "@me:server",
            type: EventType.RoomMessage,
            event_id: "$round",
            content: {
                "msgtype": MsgType.Video,
                "body": "psst-round-video-20261206-101500.mp4",
                "info": { circle: true, duration: 7000, mimetype: "video/mp4", w: 384, h: 384 },
                "eu.macet.psst.round_video": true,
                "url": "mxc://server/video",
                ...extra,
            },
        });

    const helper = (): MediaEventHelper =>
        ({
            sourceUrl: { value: Promise.resolve("blob:round-video") },
            thumbnailUrl: { value: Promise.resolve(null) },
            media: { isEncrypted: false },
        }) as unknown as MediaEventHelper;

    const renderBody = (ev: MatrixEvent, props: Record<string, unknown> = {}): ReturnType<typeof render> =>
        render(
            <MatrixClientContext.Provider value={cli}>
                <VideoBodyFactory mxEvent={ev} mediaEventHelper={helper()} {...props} />
            </MatrixClientContext.Provider>,
        );

    it("renders a round video as the circular player, with the length", () => {
        renderBody(roundEvent());
        expect(screen.getByTestId("psst-round-video")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Play round video" })).toBeInTheDocument();
        expect(screen.getByText("0:07")).toBeInTheDocument();
        expect(document.querySelector(".psst_RoundVideoBody_progress")).not.toBeNull();
    });

    it("tap loads the source and plays, tap again pauses", async () => {
        const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
            this.dispatchEvent(new Event("play"));
            return Promise.resolve();
        });
        const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (
            this: HTMLMediaElement,
        ) {
            this.dispatchEvent(new Event("pause"));
        });
        renderBody(roundEvent());
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "Play round video" }));
        });
        await waitFor(() => expect(play).toHaveBeenCalled());
        expect(document.querySelector("video")?.getAttribute("src")).toBe("blob:round-video");
        const button = await screen.findByRole("button", { name: "Pause round video" });
        expect(button).toHaveAttribute("aria-pressed", "true");
        fireEvent.click(button);
        expect(pause).toHaveBeenCalled();
        expect(await screen.findByRole("button", { name: "Play round video" })).toBeInTheDocument();
        play.mockRestore();
        pause.mockRestore();
    });

    it("an ordinary video keeps the standard body", () => {
        const ev = new MatrixEvent({
            room_id: "!room:server",
            sender: "@me:server",
            type: EventType.RoomMessage,
            event_id: "$plain",
            content: { msgtype: MsgType.Video, body: "a.mp4", info: { w: 640, h: 480 }, url: "mxc://server/v" },
        });
        renderBody(ev);
        expect(screen.queryByTestId("psst-round-video")).toBeNull();
    });

    it("a reply preview shows a small static circle", () => {
        renderBody(roundEvent(), { maxImageHeight: 96 });
        const circle = screen.getByTestId("psst-round-video");
        expect(circle).toHaveClass("psst_RoundVideoBody_compact");
        expect(screen.queryByRole("button")).toBeNull();
    });

    it("an export keeps the standard body", () => {
        renderBody(roundEvent(), { forExport: true });
        expect(screen.queryByTestId("psst-round-video")).toBeNull();
    });
});

describe("PSST (R-2701) composer round video entry", () => {
    it("is replaced by a disabled entry with the reason where recording is impossible", async () => {
        const { psstComposerTools } = await import("../PsstComposerTools");
        const room = { roomId: "!room:server" } as unknown as Room;
        // happy-dom has no MediaRecorder / getUserMedia
        render(<div>{psstComposerTools(room)}</div>);
        const entry = screen.getByTestId("psst-round-video-unavailable");
        expect(entry).toHaveAttribute("aria-disabled", "true");
        expect(entry).toHaveAccessibleDescription(/camera|record/i);
        expect(screen.queryByRole("button", { name: "Round video" })).toBeNull();
    });

    it("offers recording where MP4 can be recorded", async () => {
        const { psstComposerTools } = await import("../PsstComposerTools");
        const room = { roomId: "!room:server" } as unknown as Room;
        const mediaDevices = { getUserMedia: vi.fn() };
        Object.defineProperty(navigator, "mediaDevices", { value: mediaDevices, configurable: true });
        vi.stubGlobal("MediaRecorder", { isTypeSupported: (t: string) => t === "video/mp4" });
        Object.defineProperty(HTMLCanvasElement.prototype, "captureStream", { value: vi.fn(), configurable: true });
        try {
            render(<div>{psstComposerTools(room)}</div>);
            expect(screen.queryByTestId("psst-round-video-unavailable")).toBeNull();
            expect(screen.getByRole("button", { name: "Round video" })).toBeInTheDocument();
        } finally {
            vi.unstubAllGlobals();
            delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>).captureStream;
            Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
        }
    });
});
