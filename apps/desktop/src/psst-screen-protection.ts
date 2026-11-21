/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (D96): while the open chat has screen protection (`eu.macet.psst.screen_protection`), the main window is
 * excluded from screenshots / screen recording / screen sharing where the OS allows it
 * (`BrowserWindow.setContentProtection`, Windows and macOS; a no-op on Linux). Otherwise the user's own
 * "Electron.enableContentProtection" setting applies again.
 */

import { ipcMain } from "electron";

import Store from "./store.js";

let roomProtected = false;

/** What content protection should be right now: the open chat's protection or the user's global setting. */
export function effectiveContentProtection(): boolean {
    return roomProtected || Boolean(Store.instance?.get("enableContentProtection"));
}

/** Apply {@link effectiveContentProtection} to the main window. Also called when the global setting changes. */
export function applyContentProtection(): void {
    global.mainWindow?.setContentProtection(effectiveContentProtection());
}

/** The web app tells us whether the chat it shows now is protected. */
export function setRoomScreenProtection(enabled: boolean): void {
    roomProtected = enabled;
    applyContentProtection();
}

ipcMain.handle("psstScreenProtection", async (ev, enabled: unknown) => {
    // Only the main window's web app may change this.
    if (global.mainWindow && ev.sender !== global.mainWindow.webContents) return false;
    setRoomScreenProtection(enabled === true);
    return effectiveContentProtection();
});
