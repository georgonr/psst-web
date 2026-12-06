/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, B3): forwarding a channel post with its source (shared spec R-2701 v1). The forwarded message keeps
 * the original content and adds, inside the (encrypted) content:
 *   "eu.macet.psst.forwarded_from": {"event_id":"$p","room_id":"!c:psst.pro","via":["psst.pro"],"version":1}
 * `m.text` / `m.notice` bodies also get a readable footer for other clients:
 *   "\n\n— <channel name>: https://psst.pro/r/<room>/<event>?via=psst.pro"   (U+2014, the same in every language)
 */

import PsstPermalinkConstructor from "../../utils/permalinks/PsstPermalinkConstructor";
import { isJsonObject, jsonInt, jsonStrings, type JsonObject } from "../psstText";

export const PSST_FORWARDED_FROM_KEY = "eu.macet.psst.forwarded_from";
export const PSST_FORWARDED_FROM_VERSION = 1;

export interface PsstForwardSource {
    eventId: string;
    roomId: string;
    via: string[];
}

const psstLinks = new PsstPermalinkConstructor();

export function forwardedFromContent(source: PsstForwardSource): JsonObject {
    return {
        event_id: source.eventId,
        room_id: source.roomId,
        via: source.via,
        version: PSST_FORWARDED_FROM_VERSION,
    };
}

export function parseForwardedFrom(content: unknown): (PsstForwardSource & { version: number }) | null {
    if (!isJsonObject(content)) return null;
    const value = content[PSST_FORWARDED_FROM_KEY];
    if (!isJsonObject(value)) return null;
    const eventId = value["event_id"];
    const roomId = value["room_id"];
    const version = jsonInt(value["version"]);
    if (typeof eventId !== "string" || !eventId.startsWith("$")) return null;
    if (typeof roomId !== "string" || !roomId.startsWith("!")) return null;
    if (version === undefined || version < 1) return null;
    return { eventId, roomId, via: jsonStrings(value["via"]), version };
}

/** The permalink of the source post. */
export function forwardSourceLink(source: PsstForwardSource): string {
    return psstLinks.forEvent(source.roomId, source.eventId, source.via);
}

/** The readable footer: "\n\n— <channel name>: <link>". */
export function forwardFooter(channelName: string, source: PsstForwardSource): string {
    return `\n\n— ${channelName}: ${forwardSourceLink(source)}`;
}

/** The forwarded content of a channel post: the original content + the source (+ the footer for text / notices). */
export function withForwardSource(content: JsonObject, source: PsstForwardSource, channelName: string): JsonObject {
    const result: JsonObject = { ...content, [PSST_FORWARDED_FROM_KEY]: forwardedFromContent(source) };
    const msgtype = content["msgtype"];
    if ((msgtype === "m.text" || msgtype === "m.notice") && typeof content["body"] === "string") {
        result["body"] = content["body"] + forwardFooter(channelName, source);
    }
    return result;
}

/** The channel name from the footer of a forwarded text (for receivers that don't know the channel room). */
export function channelNameFromFooter(body: unknown, source: PsstForwardSource): string | undefined {
    if (typeof body !== "string") return undefined;
    const suffix = `: ${forwardSourceLink(source)}`;
    if (!body.endsWith(suffix)) return undefined;
    const start = body.lastIndexOf("\n\n— ");
    if (start < 0) return undefined;
    const name = body.slice(start + 4, body.length - suffix.length);
    return name.length > 0 && !name.includes("\n") ? name : undefined;
}
