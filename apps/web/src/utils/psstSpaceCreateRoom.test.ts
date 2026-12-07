/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment happy-dom

import { vi, describe, it, expect } from "vitest";
import { createTestClient, mkStubRoom } from "test-utils";
import { JoinRule } from "matrix-js-sdk/src/matrix";

import Modal from "../Modal";
import { showCreateNewRoom } from "./space";

// PSST (R-2701): live QA — "New room" in an "anyone with the link" community (join rule public) preselected a public,
// directory-listed room instead of "for community members".
describe("showCreateNewRoom in a psst community", () => {
    it.each([JoinRule.Public, JoinRule.Knock])("never preselects a public room (space join rule %s)", async (rule) => {
        const client = createTestClient();
        const space = mkStubRoom("!space:psst.pro", "Klub", client);
        vi.mocked(space.getJoinRule).mockReturnValue(rule);
        const createDialog = vi
            .spyOn(Modal, "createDialog")
            .mockReturnValue({ finished: Promise.resolve([false]), close: vi.fn() } as never);
        await showCreateNewRoom(space);
        expect(createDialog).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ defaultPublic: false, parentSpace: space }),
        );
        createDialog.mockRestore();
    });
});
