/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701): starts the per-session psst services of release 27.01 for a client and returns the stop function —
 * joining the announcements channel with a community (part A) and re-posting welcome messages after joins (B1); on
 * stop the walkie-talkie session (F) is dropped.
 */

import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { startPsstCommunities } from "./communities/communityService";
import { startPsstWelcome } from "./rooms/welcomeEvents";
import { PsstPttSession } from "./ptt/pttSession";
import { startPsstPttMembership } from "./ptt/pttMembership";

export function startPsstR2701(client: MatrixClient): () => void {
    const stops: Array<() => void> = [];
    for (const [name, start] of [
        ["communities", startPsstCommunities],
        ["welcome", startPsstWelcome],
        ["walkie-talkie", startPsstPtt],
    ] as const) {
        try {
            stops.push(start(client));
        } catch (e) {
            logger.error(`PSST (R-2701): starting ${name} failed`, e);
        }
    }
    return () => {
        for (const stop of stops.reverse()) {
            try {
                stop();
            } catch (e) {
                logger.warn("PSST (R-2701): stopping a service failed", e);
            }
        }
    };
}

/**
 * PSST (R-2701, F): logout drops the session. PSST (R-2701-UX, A0.4): the user stays in PTT rooms after disconnecting;
 * they are left with the parent or when the parent turns the walkie-talkie off.
 */
function startPsstPtt(client: MatrixClient): () => void {
    const stopMembership = startPsstPttMembership(client);
    return () => {
        stopMembership();
        PsstPttSession.instance.reset();
    };
}
