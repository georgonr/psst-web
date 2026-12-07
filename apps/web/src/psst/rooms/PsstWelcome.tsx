/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useEffect, useState } from "react";
import { type Room } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import Field from "../../components/views/elements/Field";
import { SettingsSubsection } from "../../components/views/settings/shared/SettingsSubsection";
import { graphemes } from "../psstText";
import { useRoomChangeCounter } from "./roomHooks";
import { PSST_WELCOME_MAX_CHARS, validateWelcomeText } from "./welcome";
import {
    canSetWelcome,
    currentWelcomeText,
    disableWelcome,
    dismissWelcome,
    setWelcome,
    welcomeCardFor,
    welcomeStateOfRoom,
} from "./welcomeEvents";

/**
 * PSST (R-2701, B1): the welcome card of a new member — the newest decrypted welcome sent after their join, shown
 * above the timeline until closed (the dismissal is stored on this device). Welcome events never show in the timeline.
 */
export function PsstWelcomeCard({ room }: { room: Room }): JSX.Element | null {
    useRoomChangeCounter(room);
    const [, setClosed] = useState(0);
    const client = MatrixClientPeg.get();
    if (!client) return null;
    const card = welcomeCardFor(room, client);
    if (!card) return null;
    return (
        <div className="mx_PsstWelcomeCard" role="note" data-testid="psst-welcome-card">
            <div className="mx_PsstWelcomeCard_title">👋 {_t("psst_rooms|welcome_card_title")}</div>
            <div className="mx_PsstWelcomeCard_body">{card.body}</div>
            <AccessibleButton
                className="mx_PsstWelcomeCard_close"
                onClick={() => {
                    dismissWelcome(room.roomId, card.eventId);
                    setClosed((c) => c + 1);
                }}
                aria-label={_t("action|close")}
                title={_t("action|close")}
            >
                ✕
            </AccessibleButton>
        </div>
    );
}

/**
 * PSST (R-2701, B1): "Welcome message" in the settings of a group or channel (max 1000 characters), and for a
 * community in its settings, stored in its announcements channel (`room`). Only members who may send the state see it.
 */
export function PsstWelcomeSettings({ room, description }: { room: Room; description?: string }): JSX.Element | null {
    useRoomChangeCounter(room);
    const client = MatrixClientPeg.safeGet();
    const state = welcomeStateOfRoom(room);
    const [text, setText] = useState("");
    const [loadedFor, setLoadedFor] = useState<string | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<string | null>(null);

    useEffect(() => {
        if (!state.eventId || loadedFor === state.eventId) return;
        let cancelled = false;
        setLoadedFor(state.eventId);
        currentWelcomeText(client, room)
            .then((body) => {
                if (!cancelled && body) setText((t) => (t.length === 0 ? body : t));
            })
            .catch((e) => logger.warn("psst: loading the welcome failed", e));
        return () => {
            cancelled = true;
        };
    }, [client, room, state.eventId, loadedFor]);

    if (!canSetWelcome(room, client)) return null;
    const count = graphemes(text.trim()).length;
    const validation = validateWelcomeText(text);

    const run = async (action: () => Promise<void>): Promise<void> => {
        setBusy(true);
        setMessage(null);
        try {
            await action();
        } catch (e) {
            logger.warn("psst: saving the welcome failed", e);
            setMessage(_t("psst_rooms|welcome_failed"));
        } finally {
            setBusy(false);
        }
    };

    return (
        <SettingsSubsection
            heading={_t("psst_rooms|welcome_title")}
            description={description ?? _t("psst_rooms|welcome_footer")}
            data-testid="psst-welcome-settings"
        >
            {/* PSST (R-2701-UX, B4): full width, at least 4 visible lines */}
            <Field
                element="textarea"
                className="mx_PsstWelcomeSettings_field"
                label={_t("psst_rooms|welcome_placeholder")}
                value={text}
                rows={4}
                onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setText(e.target.value)}
                disabled={busy}
            />
            <div className="mx_PsstWelcomeSettings_row">
                <span className={count > PSST_WELCOME_MAX_CHARS ? "mx_PsstWelcomeSettings_tooLong" : undefined}>
                    {count > PSST_WELCOME_MAX_CHARS
                        ? _t("psst_rooms|welcome_too_long", { max: PSST_WELCOME_MAX_CHARS })
                        : _t("psst_rooms|welcome_counter", { count, max: PSST_WELCOME_MAX_CHARS })}
                    {state.enabled && " · " + _t("psst_rooms|welcome_on")}
                </span>
                <AccessibleButton
                    kind="primary"
                    disabled={busy || !validation.ok}
                    onClick={() => {
                        if (validation.ok) void run(() => setWelcome(client, room.roomId, validation.text));
                    }}
                >
                    {_t("psst_rooms|welcome_save")}
                </AccessibleButton>
                {state.enabled && (
                    <AccessibleButton
                        kind="danger_outline"
                        disabled={busy}
                        onClick={() => void run(() => disableWelcome(client, room.roomId))}
                    >
                        {_t("psst_rooms|welcome_off")}
                    </AccessibleButton>
                )}
            </div>
            {message && <div className="mx_PsstWelcomeSettings_error">{message}</div>}
        </SettingsSubsection>
    );
}
