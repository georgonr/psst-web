/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612): starts the per-session psst services of batch R-2612 (web agent B) for a client and returns the
 * stop function — custom contact names (L2-19), history cutoffs (L2-18), scheduled messages (L2-09) and the
 * in-memory local search (L2-14).
 */

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { startPsstContacts } from "./contacts/psstContacts";
import { startPsstHistory } from "./history/historyService";
import { startPsstSchedule } from "./schedule/psstSchedule";
import { startPsstSearch } from "./search/psstSearch";
import { MessagePreviewStore } from "../stores/message-preview";

export function startPsstR2612b(client: MatrixClient): () => void {
    const stops: Array<() => void> = [];
    const run = (name: string, start: () => () => void): void => {
        try {
            stops.push(start());
        } catch (e) {
            logger.error(`PSST (R-2612): starting ${name} failed`, e);
        }
    };
    run("contacts", () => startPsstContacts(client));
    run("history", () =>
        startPsstHistory(client, (roomId) => {
            const room = client.getRoom(roomId);
            if (room) void MessagePreviewStore.instance.psstRefreshPreview(room);
        }),
    );
    run("search", () => startPsstSearch(client));
    run("schedule", () => startPsstSchedule(client));
    return () => {
        for (const stop of stops.reverse()) {
            try {
                stop();
            } catch (e) {
                logger.warn("PSST (R-2612): stopping a service failed", e);
            }
        }
    };
}
