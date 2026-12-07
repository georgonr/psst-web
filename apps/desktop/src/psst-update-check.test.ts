/*
 * PSST (R-2701-UX): Windows auto-update only runs a per-user installer named and checksummed as the page lists it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, Notification: {}, net: {}, shell: {} }));

import { isNsisInstall, windowsInstallerOf } from "./psst-update-check.js";

const SHA = "3d56063d2530074e41211d0c25871cf904dca3b6a7bc4d924824386268a9611f";

describe("windowsInstallerOf", () => {
    it("accepts a newer per-user setup.exe with a SHA-256", () => {
        const e = { build: 45, file: "psst-windows-20261210-b45-setup.exe", sha256: SHA };
        expect(windowsInstallerOf(e, 44)).toBe(e);
    });
    it("rejects the same or an older build", () => {
        expect(
            windowsInstallerOf({ build: 45, file: "psst-windows-20261210-b45-setup.exe", sha256: SHA }, 45),
        ).toBeNull();
        expect(
            windowsInstallerOf({ build: 40, file: "psst-windows-20261210-b40-setup.exe", sha256: SHA }, 45),
        ).toBeNull();
    });
    it("never runs an MSI or a file whose name does not match the build", () => {
        expect(windowsInstallerOf({ build: 42, file: "psst-windows-20261207-b42.msi", sha256: SHA }, 41)).toBeNull();
        expect(
            windowsInstallerOf({ build: 46, file: "psst-windows-20261210-b45-setup.exe", sha256: SHA }, 41),
        ).toBeNull();
        expect(windowsInstallerOf({ build: 45, file: "../evil-b45-setup.exe", sha256: SHA }, 41)).toBeNull();
    });
    it("requires a SHA-256", () => {
        expect(windowsInstallerOf({ build: 45, file: "psst-windows-20261210-b45-setup.exe" }, 41)).toBeNull();
        expect(
            windowsInstallerOf({ build: 45, file: "psst-windows-20261210-b45-setup.exe", sha256: "x" }, 41),
        ).toBeNull();
    });
    it("handles a missing entry", () => {
        expect(windowsInstallerOf(undefined, 41)).toBeNull();
    });
});

describe("isNsisInstall", () => {
    it("is true only on Windows next to the NSIS uninstaller", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psst-nsis-"));
        const exe = path.join(dir, "psst.exe");
        expect(isNsisInstall(exe, "win32")).toBe(false);
        fs.writeFileSync(path.join(dir, "Uninstall psst.exe"), "");
        expect(isNsisInstall(exe, "win32")).toBe(true);
        expect(isNsisInstall(exe, "darwin")).toBe(false);
        fs.rmSync(dir, { recursive: true, force: true });
    });
});
