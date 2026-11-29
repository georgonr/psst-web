/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-09): glue of the scheduled messages to matrix-js-sdk.
 *
 * Device mode on web / desktop: the text waits in this browser's / app's local storage (not on any server) and is
 * sent end-to-end encrypted by psst while psst is open on this device. Unlike iOS there is no background run and no
 * system reminder: if psst is closed at the time, the message goes out as soon as psst is opened again here.
 */

import { type MatrixClient, ContentHelpers, EventType, MatrixError } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { type DelayedEventsClient, type ScheduleStorage, ScheduledMessagesEngine } from "./scheduleEngine";
import { type RoomEncryption, type ScheduledMessage, MSC4140_FEATURE, parseDelayedList } from "./scheduleModel";
import { readJSON, writeJSON } from "../common/matrixRaw";

export let psstScheduleEngine: ScheduledMessagesEngine | null = null;

function storage(accountId: string): ScheduleStorage {
    const key = `psst_scheduled:${accountId}`;
    return {
        load: () => readJSON<ScheduledMessage[]>(key) ?? [],
        save: (messages) => writeJSON(key, messages.length ? messages : null),
    };
}

function delayedClient(client: MatrixClient): DelayedEventsClient {
    return {
        isSupported: () => client.doesServerSupportUnstableFeature(MSC4140_FEATURE),
        send: async (roomId, body, delayMs) => {
            try {
                const response = await client._unstable_sendDelayedEvent(
                    roomId,
                    Math.round(delayMs),
                    null,
                    EventType.RoomMessage,
                    ContentHelpers.makeTextMessage(body),
                );
                return response.delay_id;
            } catch (e) {
                throw { errcode: e instanceof MatrixError ? e.errcode : "UNKNOWN" };
            }
        },
        list: async () => {
            const ids: string[] = [];
            let from: string | undefined;
            for (let page = 0; page < 20; page++) {
                try {
                    const response = await client._unstable_getDelayedEvents(undefined, undefined, from);
                    const parsed = parseDelayedList(response);
                    ids.push(...parsed.delayIds);
                    if (!parsed.nextBatch || parsed.nextBatch === from) return ids;
                    from = parsed.nextBatch;
                } catch (e) {
                    logger.warn("PSST (L2-09): listing delayed events failed", e);
                    return null;
                }
            }
            return ids;
        },
        cancel: async (delayId) => {
            try {
                await client._unstable_cancelScheduledDelayedEvent(delayId);
                return true;
            } catch {
                return false;
            }
        },
        sendNow: async (delayId) => {
            try {
                await client._unstable_sendScheduledDelayedEvent(delayId);
                return true;
            } catch {
                return false;
            }
        },
    };
}

/** The encryption state as far as this client knows it. Unknown → treated as encrypted. */
export async function roomEncryption(client: MatrixClient, roomId: string): Promise<RoomEncryption> {
    const room = client.getRoom(roomId);
    if (!room) return "unknown";
    try {
        if (await client.getCrypto()?.isEncryptionEnabledInRoom(roomId)) return "encrypted";
    } catch {
        return "unknown";
    }
    if (room.currentState.getStateEvents(EventType.RoomEncryption, "")) return "encrypted";
    return room.currentState.getStateEvents(EventType.RoomCreate, "") ? "notEncrypted" : "unknown";
}

export function startPsstSchedule(client: MatrixClient): () => void {
    const accountId = client.getSafeUserId();
    const engine = new ScheduledMessagesEngine(
        accountId,
        storage(accountId),
        delayedClient(client),
        async (roomId, body) => {
            try {
                await client.sendMessage(roomId, ContentHelpers.makeTextMessage(body));
                return true;
            } catch (e) {
                logger.warn("PSST (L2-09): sending a scheduled message failed", e);
                return false;
            }
        },
    );
    psstScheduleEngine = engine;
    engine.start();
    return () => {
        engine.stop();
        if (psstScheduleEngine === engine) psstScheduleEngine = null;
    };
}
