/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// PSST (D111): the matrix.to gate also runs with the unit tests, so a new matrix.to builder fails CI locally.
describe("PSST (D111) gate: no matrix.to outside the allowlist", () => {
    it("sources pass scripts/psst/check-no-matrix-to.mjs", () => {
        const script = fileURLToPath(new URL("../../../../../scripts/psst/check-no-matrix-to.mjs", import.meta.url));
        const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
        // On failure show the script's report (the offending lines) instead of just the exit code.
        expect(result.status === 0 ? "" : result.stderr || `exit ${result.status}`).toBe("");
    });
});
