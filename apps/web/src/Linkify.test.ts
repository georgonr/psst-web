/*
Copyright 2024 New Vector Ltd.
Copyright 2021 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { describe, it, expect, vi } from "vitest";

import { LinkedTextConfiguration, roomAliasEventListeners, transformTags, userIdEventListeners } from "./Linkify";
import dispatcher from "./dispatcher/dispatcher";
import { Action } from "./dispatcher/actions";
import * as permalinkUtils from "./utils/permalinks/Permalinks";

describe("linkify-matrix", () => {
    describe("roomalias plugin", () => {
        it("should intercept clicks with a ViewRoom dispatch", () => {
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});

            const handlers = roomAliasEventListeners("#room:server.com");
            const event = new MouseEvent("mousedown");
            event.preventDefault = vi.fn();
            handlers!.click(event);
            expect(event.preventDefault).toHaveBeenCalled();
            expect(dispatchSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    action: Action.ViewRoom,
                    room_alias: "#room:server.com",
                }),
            );
        });
    });

    describe("userid plugin", () => {
        it("should intercept clicks with a ViewUser dispatch", () => {
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch").mockImplementation(() => {});

            const handlers = userIdEventListeners("@localpart:server.com");

            const event = new MouseEvent("mousedown");
            event.preventDefault = vi.fn();
            handlers!.click(event);
            expect(event.preventDefault).toHaveBeenCalled();
            expect(dispatchSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    action: Action.ViewUser,
                    member: expect.objectContaining({
                        userId: "@localpart:server.com",
                    }),
                }),
            );
        });
    });

    it("keeps application permalinks local", () => {
        const permalinkSpy = vi
            .spyOn(permalinkUtils, "tryTransformPermalinkToLocalHref")
            .mockReturnValue("#/room/!room:server");

        const result = transformTags.a("a", { href: "https://matrix.to/#/!room:server" });

        expect(result.attribs).toEqual({
            href: "https://matrix.to/#/!room:server",
            rel: "noreferrer noopener",
        });
        permalinkSpy.mockRestore();
    });

    describe("PSST (D111): psst.pro links open inside the client", () => {
        it.each([
            "https://psst.pro/u/@alice:psst.pro",
            "https://psst.pro/r/%23general:psst.pro",
            "https://psst.pro/r/#general:psst.pro",
            "https://www.psst.pro/r/!room:psst.pro/$evt?via=psst.pro",
            "https://matrix.to/#/!room:server",
            "https://app.psst.pro/#/room/#general:psst.pro",
        ])("%s is not opened in a new tab", (href) => {
            expect(transformTags.a("a", { href }).attribs.target).toBeUndefined();
            expect(LinkedTextConfiguration.urlTargetTransformer(href)).toBe("");
        });

        it("other psst.pro pages still open in a new tab", () => {
            expect(transformTags.a("a", { href: "https://psst.pro/privacy" }).attribs.target).toBe("_blank");
            expect(LinkedTextConfiguration.urlTargetTransformer("https://psst.pro/privacy")).toBe("_blank");
        });

        it("a psst.pro user link opens the user", () => {
            const dispatchSpy = vi.spyOn(dispatcher, "dispatch");
            const event = new MouseEvent("click", { cancelable: true });
            LinkedTextConfiguration.urlListener("https://psst.pro/u/@alice:psst.pro")!.click!(event);
            expect(event.defaultPrevented).toBe(true);
            expect(dispatchSpy).toHaveBeenCalledWith(
                expect.objectContaining({
                    action: Action.ViewUser,
                    member: expect.objectContaining({ userId: "@alice:psst.pro" }),
                }),
            );
            dispatchSpy.mockRestore();
        });

        it("a psst.pro room link navigates locally", () => {
            const event = new MouseEvent("click", { cancelable: true });
            LinkedTextConfiguration.urlListener("https://psst.pro/r/%23general:psst.pro")!.click!(event);
            expect(event.defaultPrevented).toBe(true);
            expect(globalThis.location.hash).toBe("#/room/#general:psst.pro");
        });
    });
});
