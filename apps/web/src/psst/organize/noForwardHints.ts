/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import { type MatrixEvent } from "matrix-js-sdk/src/matrix";

import { MatrixClientPeg } from "../../MatrixClientPeg";
import { isNoForwardEvent } from "./noForward";

/**
 * PSST (R-2612, L2-12): the message render hints with media downloading turned off when the event's room has
 * no-forwarding on. Element uses `allowDownloadingMedia` for the download button of the action bar and the image
 * viewer, so both disappear there.
 */
export function withPsstNoForwardHints<H extends { allowDownloadingMedia?: () => Promise<boolean> }>(
    mxEvent: MatrixEvent,
    hints: H | null,
): H | null {
    if (!isNoForwardEvent(MatrixClientPeg.get(), mxEvent)) return hints;
    return { ...hints, allowDownloadingMedia: async (): Promise<boolean> => false } as H;
}
