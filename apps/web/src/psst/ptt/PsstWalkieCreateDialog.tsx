/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701-UX, A2): „+ Nová vysielačka“ — three choices with one-line descriptions:
 *  (a) „S jedným kontaktom“: one contact (an existing 1:1 walkie-talkie is reused);
 *  (b) „Izba s viacerými ľuďmi“: several contacts and a name;
 *  (c) „Pre komunitu“: a community where I am PL ≥ 50, then a new room for the whole community (name) or turning it on
 *      in an existing group / channel of it.
 * „Vytvoriť“ runs both steps (`createWalkie`); then the walkie room screen opens.
 */

import React, { type JSX, useEffect, useMemo, useState } from "react";
import { type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import DialogButtons from "../../components/views/elements/DialogButtons";
import Field from "../../components/views/elements/Field";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import RoomAvatar from "../../components/views/avatars/RoomAvatar";
import BaseAvatar from "../../components/views/avatars/BaseAvatar";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { mediaFromMxc } from "../../customisations/Media";
import DMRoomMap from "../../utils/DMRoomMap";
import { psstExactUserId } from "../../utils/psstExactUserId";
import { PsstNicknameStore } from "../contacts/nicknameStore";
import { isPsstPttRoom } from "./pttRoomType";
import { viewWalkie } from "./walkieNav";
import { createWalkie, walkieCommunities, walkieEnableCandidates, type WalkieCreateRequest } from "./walkieRooms";

type Kind = "direct" | "group" | "community";

interface Contact {
    userId: string;
    name: string;
    avatarUrl?: string;
    direct: boolean;
}

const MXID = /^@[^:\s]+:[^\s]+$/;

/** People I know: DM partners first, then members of my rooms; by name. */
export function knownContacts(client: MatrixClient): Contact[] {
    const me = client.getUserId();
    const contacts = new Map<string, Contact>();
    const dmUsers = new Set(Object.keys(DMRoomMap.shared()?.getUniqueRoomsWithIndividuals() ?? {}));
    for (const room of client.getRooms()) {
        if (room.getMyMembership() !== KnownMembership.Join || room.isSpaceRoom() || isPsstPttRoom(room)) continue;
        for (const member of room.getJoinedMembers()) {
            if (member.userId === me || contacts.has(member.userId)) continue;
            contacts.set(member.userId, {
                userId: member.userId,
                name: PsstNicknameStore.instance.nickname(member.userId) ?? member.name ?? member.userId,
                avatarUrl: member.getMxcAvatarUrl(),
                direct: dmUsers.has(member.userId),
            });
        }
    }
    return [...contacts.values()].sort((a, b) =>
        a.direct !== b.direct ? (a.direct ? -1 : 1) : a.name.localeCompare(b.name),
    );
}

function ContactPicker({
    client,
    multiple,
    selected,
    onChange,
}: {
    client: MatrixClient;
    multiple: boolean;
    selected: string[];
    onChange: (ids: string[]) => void;
}): JSX.Element {
    const [query, setQuery] = useState("");
    const all = useMemo(() => knownContacts(client), [client]);
    const q = query.trim().toLowerCase();
    const shown = all.filter((c) => !q || c.name.toLowerCase().includes(q) || c.userId.toLowerCase().includes(q));
    // PSST (R-2701-UX QA): no user directory on the server (D88) — a short account name ("jana") is looked up as
    // @jana:<my server> and offered once its profile exists, like in the invite / start-chat dialog.
    const short = MXID.test(query.trim()) ? null : psstExactUserId(query.replace(/^\s*@/, ""), client.getDomain());
    const [found, setFound] = useState<{ userId: string; name: string; avatarUrl?: string } | null>(null);
    useEffect(() => {
        setFound(null);
        if (!short || short === client.getUserId() || all.some((c) => c.userId === short)) return;
        let live = true;
        const timer = setTimeout(() => {
            client
                .getProfileInfo(short)
                .then((p) => live && setFound({ userId: short, name: p.displayname || short, avatarUrl: p.avatar_url }))
                .catch(() => {});
        }, 300);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [short, client, all]);
    const typed = MXID.test(query.trim()) && !all.some((c) => c.userId === query.trim()) ? query.trim() : null;
    const toggle = (userId: string): void => {
        if (!multiple) return onChange(selected.includes(userId) ? [] : [userId]);
        onChange(selected.includes(userId) ? selected.filter((id) => id !== userId) : [...selected, userId]);
    };
    const row = (c: Contact): JSX.Element => (
        <li key={c.userId}>
            <label className="mx_PsstWalkieCreate_contact">
                <input
                    type={multiple ? "checkbox" : "radio"}
                    name="psst-walkie-contact"
                    checked={selected.includes(c.userId)}
                    onChange={() => toggle(c.userId)}
                />
                <BaseAvatar
                    name={c.name}
                    idName={c.userId}
                    url={c.avatarUrl ? (mediaFromMxc(c.avatarUrl).getSquareThumbnailHttp(32) ?? undefined) : undefined}
                    size="32px"
                />
                <span className="mx_PsstWalkieCreate_contactText">
                    <span>{c.name}</span>
                    <span className="mx_PsstHint">{c.userId}</span>
                </span>
            </label>
        </li>
    );
    return (
        <div className="mx_PsstWalkieCreate_picker">
            <Field
                label={_t("psst_ptt|search_people")}
                value={query}
                autoFocus
                onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setQuery(ev.target.value)}
            />
            {multiple && selected.length > 0 && (
                <p className="mx_PsstHint">{_t("psst_ptt|selected_count", { number: selected.length })}</p>
            )}
            <ul className="mx_PsstWalkieCreate_contacts" data-testid="psst-walkie-contacts">
                {typed && row({ userId: typed, name: typed, direct: false })}
                {found && found.userId === short && row({ ...found, direct: false })}
                {/* selected people stay visible while searching */}
                {all.filter((c) => selected.includes(c.userId) && !shown.includes(c)).map(row)}
                {shown.map(row)}
            </ul>
            {shown.length === 0 && !typed && !found && <p className="mx_PsstHint">{_t("psst_ptt|no_people")}</p>}
        </div>
    );
}

export function PsstWalkieCreateDialog({ onFinished }: { onFinished: (created?: boolean) => void }): JSX.Element {
    // Modal.createDialog renders this outside MatrixClientContext (BaseDialog only provides it to its children).
    const client = MatrixClientPeg.safeGet();
    const [kind, setKind] = useState<Kind | null>(null);
    const [people, setPeople] = useState<string[]>([]);
    const [name, setName] = useState(_t("psst_ptt|title"));
    const [space, setSpace] = useState<Room | null>(null);
    const [communityMode, setCommunityMode] = useState<"new" | "existing">("new");
    const [existing, setExisting] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    let request: WalkieCreateRequest | null = null;
    if (kind === "direct" && people.length === 1) request = { kind: "direct", userId: people[0] };
    if (kind === "group" && people.length > 0 && name.trim()) {
        request = { kind: "group", name, invite: people };
    }
    if (kind === "community" && space) {
        if (communityMode === "new" && name.trim()) request = { kind: "community", spaceId: space.roomId, name };
        if (communityMode === "existing" && existing) request = { kind: "existing", roomId: existing };
    }

    const onCreate = async (): Promise<void> => {
        if (!request) return;
        setBusy(true);
        setError(null);
        try {
            const result = await createWalkie(client, request);
            onFinished(true);
            viewWalkie(result.roomId);
        } catch (e) {
            logger.warn("psst walkie: creating failed", e);
            setBusy(false);
            setError(_t("psst_ptt|create_failed"));
        }
    };

    let body: JSX.Element;
    if (!kind) {
        const choice = (k: Kind, label: string, description: string): JSX.Element => (
            <li key={k}>
                <AccessibleButton
                    className="mx_PsstWalkieCreate_kind"
                    onClick={() => {
                        setKind(k);
                        setPeople([]);
                    }}
                    data-testid={`psst-walkie-kind-${k}`}
                >
                    <span className="mx_PsstWalkieCreate_kindLabel">{label}</span>
                    <span className="mx_PsstHint">{description}</span>
                </AccessibleButton>
            </li>
        );
        body = (
            <ul className="mx_PsstWalkieCreate_kinds">
                {choice("direct", _t("psst_ptt|kind_direct"), _t("psst_ptt|kind_direct_description"))}
                {choice("group", _t("psst_ptt|kind_group"), _t("psst_ptt|kind_group_description"))}
                {choice("community", _t("psst_ptt|kind_community"), _t("psst_ptt|kind_community_description"))}
            </ul>
        );
    } else if (kind === "direct") {
        body = (
            <>
                <h4>{_t("psst_ptt|pick_contact")}</h4>
                <ContactPicker client={client} multiple={false} selected={people} onChange={setPeople} />
            </>
        );
    } else if (kind === "group") {
        body = (
            <>
                <Field
                    label={_t("psst_ptt|name_label")}
                    value={name}
                    maxLength={255}
                    onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setName(ev.target.value)}
                />
                <h4>{_t("psst_ptt|pick_people")}</h4>
                <ContactPicker client={client} multiple={true} selected={people} onChange={setPeople} />
            </>
        );
    } else {
        const communities = walkieCommunities(client);
        const candidates = space ? walkieEnableCandidates(client, space) : [];
        body = (
            <>
                <h4>{_t("psst_ptt|pick_community")}</h4>
                {communities.length === 0 ? (
                    <p className="mx_PsstHint">{_t("psst_ptt|no_communities")}</p>
                ) : (
                    <ul className="mx_PsstWalkieCreate_rooms" data-testid="psst-walkie-communities">
                        {communities.map((c) => (
                            <li key={c.roomId}>
                                <label className="mx_PsstWalkieCreate_contact">
                                    <input
                                        type="radio"
                                        name="psst-walkie-community"
                                        checked={space?.roomId === c.roomId}
                                        onChange={() => {
                                            setSpace(c);
                                            setExisting(null);
                                        }}
                                    />
                                    <RoomAvatar room={c} size="32px" />
                                    <span>{c.name}</span>
                                </label>
                            </li>
                        ))}
                    </ul>
                )}
                {space && (
                    <>
                        <label className="mx_PsstWalkieCreate_mode">
                            <input
                                type="radio"
                                name="psst-walkie-mode"
                                checked={communityMode === "new"}
                                onChange={() => setCommunityMode("new")}
                            />
                            {_t("psst_ptt|community_new")}
                        </label>
                        {communityMode === "new" && (
                            <Field
                                label={_t("psst_ptt|name_label")}
                                value={name}
                                maxLength={255}
                                onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setName(ev.target.value)}
                            />
                        )}
                        <label className="mx_PsstWalkieCreate_mode">
                            <input
                                type="radio"
                                name="psst-walkie-mode"
                                checked={communityMode === "existing"}
                                onChange={() => setCommunityMode("existing")}
                            />
                            {_t("psst_ptt|community_existing")}
                        </label>
                        {communityMode === "existing" &&
                            (candidates.length === 0 ? (
                                <p className="mx_PsstHint">{_t("psst_ptt|no_existing")}</p>
                            ) : (
                                <ul className="mx_PsstWalkieCreate_rooms">
                                    {candidates.map((r) => (
                                        <li key={r.roomId}>
                                            <label className="mx_PsstWalkieCreate_contact">
                                                <input
                                                    type="radio"
                                                    name="psst-walkie-existing"
                                                    checked={existing === r.roomId}
                                                    onChange={() => setExisting(r.roomId)}
                                                />
                                                <RoomAvatar room={r} size="32px" />
                                                <span>{r.name}</span>
                                            </label>
                                        </li>
                                    ))}
                                </ul>
                            ))}
                    </>
                )}
            </>
        );
    }

    const title =
        kind === "direct"
            ? _t("psst_ptt|kind_direct")
            : kind === "group"
              ? _t("psst_ptt|kind_group")
              : kind === "community"
                ? _t("psst_ptt|kind_community")
                : _t("psst_ptt|new_walkie");

    return (
        <BaseDialog
            className="mx_PsstWalkieCreateDialog"
            title={title}
            onFinished={() => onFinished(false)}
            contentId="mx_PsstWalkieCreateDialog_content"
        >
            <div className="mx_Dialog_content" id="mx_PsstWalkieCreateDialog_content">
                {body}
                {error && <p className="mx_PsstError">{error}</p>}
            </div>
            {kind && (
                <DialogButtons
                    primaryButton={busy ? _t("psst_ptt|creating") : _t("action|create")}
                    primaryDisabled={!request || busy}
                    onPrimaryButtonClick={() => void onCreate()}
                    cancelButton={_t("action|back")}
                    onCancel={() => (busy ? undefined : setKind(null))}
                />
            )}
        </BaseDialog>
    );
}
