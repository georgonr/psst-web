/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useMemo, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";

import { _t } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import Spinner from "../../components/views/elements/Spinner";
import SdkConfig from "../../SdkConfig";
import { formatFullDate } from "../../DateUtils";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import { type SearchCategory, SEARCH_CATEGORIES } from "./searchIndex";
import { loadOlder, psstSearchIndex, psstSearchPersistent } from "./psstSearch";
import { PsstNicknameStore } from "../contacts/nicknameStore";
import { personName } from "../contacts/nicknames";
import { type Snippet } from "../common/fold";

function categoryLabel(c: SearchCategory): string {
    switch (c) {
        case "all":
            return _t("psst_search|type_all");
        case "photos":
            return _t("psst_search|type_photos");
        case "files":
            return _t("psst_search|type_files");
        case "links":
            return _t("psst_search|type_links");
    }
}

function senderName(room: Room | null, userId: string): string {
    const member = room?.getMember(userId);
    return personName(userId, member?.rawDisplayName, PsstNicknameStore.instance.map);
}

function SnippetView({ snippet }: { snippet: Snippet }): JSX.Element {
    const parts: JSX.Element[] = [];
    const chars = Array.from(snippet.text);
    let position = 0;
    for (const [start, end] of snippet.highlights) {
        if (start > position) parts.push(<span key={`t${start}`}>{chars.slice(position, start).join("")}</span>);
        parts.push(<mark key={`m${start}`}>{chars.slice(start, end).join("")}</mark>);
        position = end;
    }
    parts.push(<span key="rest">{chars.slice(position).join("")}</span>);
    return <>{parts}</>;
}

interface Props {
    room?: Room;
    onFinished: () => void;
}

/** PSST (R-2612, L2-14): search with filters in the messages this device loaded and decrypted. */
export default function PsstSearchDialog({ room, onFinished }: Props): JSX.Element {
    const client = MatrixClientPeg.safeGet();
    const brand = SdkConfig.get().brand;
    const [query, setQuery] = useState("");
    const [roomId, setRoomId] = useState<string | null>(room?.roomId ?? null);
    const [senderId, setSenderId] = useState<string | null>(null);
    const [category, setCategory] = useState<SearchCategory>("all");
    const [loading, setLoading] = useState(false);
    const [generation, setGeneration] = useState(0);

    const hits = useMemo(
        () => psstSearchIndex.search(query, { roomId, senderId, category }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [query, roomId, senderId, category, generation],
    );
    const filterRoom = roomId ? client.getRoom(roomId) : null;
    const senders = useMemo(
        () =>
            psstSearchIndex
                .senderIds(roomId)
                .map((id) => ({ id, name: senderName(filterRoom ?? null, id) }))
                .sort((a, b) => a.name.localeCompare(b.name)),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [roomId, generation],
    );

    const onLoadOlder = async (): Promise<void> => {
        if (!roomId) return;
        setLoading(true);
        try {
            await loadOlder(client, roomId);
        } finally {
            setLoading(false);
            setGeneration((g) => g + 1);
        }
    };

    const onOpen = (targetRoomId: string, eventId: string): void => {
        defaultDispatcher.dispatch<ViewRoomPayload>({
            action: Action.ViewRoom,
            room_id: targetRoomId,
            event_id: eventId,
            highlighted: true,
            metricsTrigger: undefined,
        });
        onFinished();
    };

    const noFilter = !query.trim() && !roomId && !senderId && category === "all";

    return (
        <BaseDialog className="psst_SearchDialog" title={_t("psst_search|title")} onFinished={onFinished}>
            <input
                className="psst_SearchDialog_query"
                type="search"
                autoFocus
                value={query}
                placeholder={_t("psst_search|placeholder")}
                onChange={(e) => setQuery(e.target.value)}
            />
            <div className="psst_SearchDialog_filters">
                <label>
                    <span>{_t("psst_search|filter_chat")}</span>
                    <select
                        value={roomId ?? ""}
                        onChange={(e) => {
                            setRoomId(e.target.value || null);
                            setSenderId(null);
                        }}
                    >
                        <option value="">{_t("psst_search|all_chats")}</option>
                        {room && <option value={room.roomId}>{_t("psst_search|this_chat")}</option>}
                    </select>
                </label>
                <label>
                    <span>{_t("psst_search|filter_sender")}</span>
                    <select value={senderId ?? ""} onChange={(e) => setSenderId(e.target.value || null)}>
                        <option value="">{_t("psst_search|all_senders")}</option>
                        {senders.map((s) => (
                            <option key={s.id} value={s.id}>
                                {s.name}
                            </option>
                        ))}
                    </select>
                </label>
                <div className="psst_SearchDialog_chips" role="radiogroup">
                    {SEARCH_CATEGORIES.map((c) => (
                        <AccessibleButton
                            key={c}
                            kind={c === category ? "primary_sm" : "secondary"}
                            role="radio"
                            aria-checked={c === category}
                            onClick={() => setCategory(c)}
                        >
                            {categoryLabel(c)}
                        </AccessibleButton>
                    ))}
                </div>
            </div>
            {noFilter ? (
                <p className="psst_hint">{_t("psst_search|hint")}</p>
            ) : hits.length === 0 ? (
                <p>{_t("psst_search|no_results")}</p>
            ) : (
                <ul className="psst_SearchDialog_results">
                    {hits.map(({ message, snippet }) => {
                        const r = client.getRoom(message.roomId);
                        return (
                            <li key={message.eventId}>
                                <AccessibleButton
                                    className="psst_SearchDialog_result"
                                    onClick={() => onOpen(message.roomId, message.eventId)}
                                >
                                    <div className="psst_hint">
                                        {r?.name ?? message.roomId} · {senderName(r, message.senderId)} ·{" "}
                                        {formatFullDate(new Date(message.ts), false, false)}
                                    </div>
                                    <div>
                                        <SnippetView snippet={snippet} />
                                    </div>
                                </AccessibleButton>
                            </li>
                        );
                    })}
                </ul>
            )}
            {roomId &&
                (loading ? (
                    <Spinner />
                ) : (
                    <AccessibleButton kind="link" onClick={onLoadOlder}>
                        {_t("psst_search|load_older")}
                    </AccessibleButton>
                ))}
            <p className="psst_hint">
                {/* PSST (R-2701): saved encrypted where IndexedDB + WebCrypto exist, otherwise in memory as before */}
                {psstSearchPersistent()
                    ? _t("psst_search|footer_saved", { brand, number: psstSearchIndex.count })
                    : _t("psst_search|footer", { brand, number: psstSearchIndex.count })}
            </p>
        </BaseDialog>
    );
}
