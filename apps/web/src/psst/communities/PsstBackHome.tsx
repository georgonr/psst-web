/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, B2): inside a community the room list shows its groups and channels under the community's name;
 * this row is the clear way back to „Domov / Home“ (all chats).
 */

import React, { type JSX } from "react";
import { ArrowLeftIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../languageHandler";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import { SDKContextClass } from "../../contexts/SDKContextClass";
import { MetaSpace } from "../../stores/spaces";

export function PsstBackHome(): JSX.Element {
    return (
        <AccessibleButton
            className="mx_PsstBackHome"
            onClick={() => SDKContextClass.instance.spaceStore.setActiveSpace(MetaSpace.Home)}
            title={_t("psst_communities|back_home_tooltip")}
            data-testid="psst-back-home"
        >
            <ArrowLeftIcon width="20px" height="20px" />
            <span>{_t("psst_communities|back_home")}</span>
        </AccessibleButton>
    );
}
