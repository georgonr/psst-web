/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A1): „Vysielačka / Walkie-talkie“ in the space panel, styled like Home and the communities, with a
 * one-line description in the tooltip. Opens the Walkie-talkie screen in the main area; a dot while connected.
 */

import React, { type JSX } from "react";
import classNames from "classnames";

import { _t } from "../../languageHandler";
import { useEventEmitterState } from "../../hooks/useEventEmitter";
import { SpaceButton } from "../../components/views/spaces/SpaceTreeLevel";
import { PsstWalkieIcon } from "./PsstWalkieIcon";
import { usePttView } from "./PsstPttHost";
import { PsstWalkieNav, viewWalkie, WALKIE_NAV_UPDATE } from "./walkieNav";

export function PsstWalkieSpaceItem({ isPanelCollapsed }: { isPanelCollapsed: boolean }): JSX.Element {
    const active = useEventEmitterState(PsstWalkieNav.instance, WALKIE_NAV_UPDATE, () => PsstWalkieNav.instance.active);
    const view = usePttView();
    const connected = view.phase === "connected";
    return (
        <li
            className={classNames("mx_SpaceItem mx_PsstWalkieSpaceItem", { collapsed: isPanelCollapsed })}
            role="treeitem"
            aria-selected={active}
        >
            <SpaceButton
                className={classNames("mx_PsstWalkieSpaceButton", { mx_PsstWalkieSpaceButton_live: connected })}
                label={_t("psst_ptt|title")}
                caption={_t("psst_ptt|walkie_tooltip")}
                selected={active}
                isNarrow={isPanelCollapsed}
                size="32px"
                icon={<PsstWalkieIcon />}
                onClick={() => viewWalkie(connected ? view.parentRoomId : null)}
                data-testid="psst-walkie-space-button"
            />
        </li>
    );
}
