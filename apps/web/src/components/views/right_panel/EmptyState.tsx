/*
Copyright 2024 New Vector Ltd.
Copyright 2024 The Matrix.org Foundation C.I.C.

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type ComponentType } from "react";
import { Text } from "@vector-im/compound-web";
import { Flex } from "@element-hq/web-shared-components";

interface Props {
    Icon: ComponentType<React.SVGAttributes<SVGElement>>;
    title: string;
    description: string;
    /** PSST (R-2701-UX, B5): extra content under the description (the „Viac v pomocníkovi“ link). */
    children?: React.ReactNode;
}

const EmptyState: React.FC<Props> = ({ Icon, title, description, children }) => {
    return (
        <Flex className="mx_EmptyState" direction="column" gap="var(--cpd-space-4x)" align="center" justify="center">
            <Icon width="32px" height="32px" />
            <Text size="lg" weight="semibold">
                {title}
            </Text>
            <Text size="md" weight="regular">
                {description}
            </Text>
            {children}
        </Flex>
    );
};

export default EmptyState;
