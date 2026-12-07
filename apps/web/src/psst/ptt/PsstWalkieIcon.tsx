/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A1): the walkie-talkie icon (an antenna with radio waves, like SF Symbol
 * `antenna.radiowaves.left.and.right` / Material `settings_input_antenna`); compound has none. Uses `currentColor`.
 */

import React, { type JSX, type SVGProps } from "react";

export function PsstWalkieIcon(props: SVGProps<SVGSVGElement>): JSX.Element {
    return (
        <svg
            width="1em"
            height="1em"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden={true}
            {...props}
        >
            <circle cx="12" cy="10" r="2" fill="currentColor" stroke="none" />
            <path d="M12 12v9" />
            <path d="M9 21h6" />
            <path d="M8.5 6.5a5 5 0 0 0 0 7" />
            <path d="M15.5 6.5a5 5 0 0 1 0 7" />
            <path d="M5.6 3.6a9 9 0 0 0 0 12.8" />
            <path d="M18.4 3.6a9 9 0 0 1 0 12.8" />
        </svg>
    );
}
