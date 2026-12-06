/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import DialogButtons from "../../components/views/elements/DialogButtons";
import Field from "../../components/views/elements/Field";
import StyledRadioGroup from "../../components/views/elements/StyledRadioGroup";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import {
    channelInviteLink,
    channelServerName,
    isValidAliasLocalPart,
    normalizedAlias,
    type PsstChannelAccess,
    type PsstChannelCreationRequest,
    suggestedAlias,
    validateChannelRequest,
} from "./channels";
import { createChannel } from "./channelEvents";
import { addChildToCommunity } from "../communities/communityEvents";

interface Props {
    onFinished: (created?: boolean) => void;
    /** PSST (R-2701): create the channel in this community (a child; "only invited" becomes "community members"). */
    community?: Room;
}

/**
 * PSST (R-2612, L2-02): "New channel" — name, description, who can join, address. Creates the channel room and its
 * encrypted discussion group and links them.
 */
export function PsstChannelCreateDialog({ onFinished, community }: Props): JSX.Element {
    // Modal.createDialog renders this outside MatrixClientContext (BaseDialog only provides it to its children).
    const client = MatrixClientPeg.safeGet();
    const [name, setName] = useState("");
    const [topic, setTopic] = useState("");
    const [access, setAccess] = useState<PsstChannelAccess>("public_link");
    const [alias, setAlias] = useState("");
    const [aliasEdited, setAliasEdited] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const request: PsstChannelCreationRequest = {
        name,
        topic,
        access,
        aliasLocalPart: access === "public_link" ? alias : "",
        creatorUserId: client.getSafeUserId(),
        communityRoomId: community?.roomId,
    };
    const errors = validateChannelRequest(request);
    const server = channelServerName(request);
    const aliasValue = normalizedAlias(request);
    const linkPreview =
        aliasValue && isValidAliasLocalPart(aliasValue)
            ? channelInviteLink("!", `#${aliasValue}:${server}`, server)
            : _t("psst_rooms|channel_create_link_by_id");

    const onCreate = async (): Promise<void> => {
        if (errors.length > 0) return;
        setBusy(true);
        setError(null);
        const result = await createChannel(client, request);
        if (result.ok && community) {
            try {
                await addChildToCommunity(client, community, result.channelRoomId);
            } catch (e) {
                logger.warn("psst: adding the channel to the community failed", e);
            }
        }
        if (result.ok) {
            onFinished(true);
            dis.dispatch<ViewRoomPayload>({
                action: Action.ViewRoom,
                room_id: result.channelRoomId,
                metricsTrigger: "Created",
            });
            return;
        }
        setBusy(false);
        switch (result.error) {
            case "invalid":
                setError(_t("psst_rooms|channel_create_invalid"));
                break;
            case "channel_room_failed":
                setError(_t("psst_rooms|channel_create_failed_alias"));
                break;
            default:
                setError(_t("psst_rooms|channel_create_failed_link"));
        }
    };

    return (
        <BaseDialog
            className="mx_PsstChannelCreateDialog"
            title={_t("psst_rooms|channel_create_title")}
            onFinished={() => onFinished(false)}
            contentId="mx_PsstChannelCreateDialog_content"
        >
            <div className="mx_Dialog_content" id="mx_PsstChannelCreateDialog_content">
                <p>{_t("psst_rooms|channel_create_intro")}</p>
                <Field
                    label={_t("psst_rooms|channel_create_name")}
                    value={name}
                    autoFocus
                    maxLength={255}
                    onChange={(ev: React.ChangeEvent<HTMLInputElement>) => {
                        setName(ev.target.value);
                        if (!aliasEdited) setAlias(suggestedAlias(ev.target.value));
                    }}
                />
                <Field
                    label={_t("psst_rooms|channel_create_topic")}
                    value={topic}
                    onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setTopic(ev.target.value)}
                />
                <h4>{_t("psst_rooms|channel_create_access")}</h4>
                <StyledRadioGroup
                    name="psstChannelAccess"
                    value={access}
                    onChange={(value) => setAccess(value)}
                    definitions={[
                        {
                            value: "public_link",
                            label: _t("psst_rooms|channel_access_public"),
                            description: _t("psst_rooms|channel_access_public_footer"),
                        },
                        {
                            value: "invite_only",
                            label: community
                                ? _t("psst_communities|group_access_members")
                                : _t("psst_rooms|channel_access_invite"),
                            description: community ? undefined : _t("psst_rooms|channel_access_invite_footer"),
                        },
                    ]}
                />
                {access === "public_link" && (
                    <>
                        <h4>{_t("psst_rooms|channel_create_alias_header")}</h4>
                        <Field
                            label={_t("psst_rooms|channel_create_alias")}
                            prefixComponent={<span>#</span>}
                            postfixComponent={<span>:{server}</span>}
                            value={alias}
                            onChange={(ev: React.ChangeEvent<HTMLInputElement>) => {
                                setAliasEdited(true);
                                setAlias(ev.target.value);
                            }}
                        />
                        {errors.includes("invalid_alias") && (
                            <p className="mx_PsstError">{_t("psst_rooms|channel_create_alias_invalid")}</p>
                        )}
                        <p className="mx_PsstHint">{linkPreview}</p>
                    </>
                )}
                <p className="mx_PsstHint">🔒 {_t("psst_rooms|channel_create_e2ee")}</p>
                <p className="mx_PsstHint">💬 {_t("psst_rooms|channel_create_discussion")}</p>
                <p className="mx_PsstHint">{_t("psst_rooms|channel_create_how_footer")}</p>
                {error && <p className="mx_PsstError">{error}</p>}
            </div>
            <DialogButtons
                primaryButton={_t("psst_rooms|channel_create_action")}
                primaryDisabled={errors.length > 0 || busy}
                onPrimaryButtonClick={() => void onCreate()}
                onCancel={() => onFinished(false)}
            />
        </BaseDialog>
    );
}
