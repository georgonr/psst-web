/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useEffect, useMemo, useRef, useState } from "react";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import DialogButtons from "../../components/views/elements/DialogButtons";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import { Playback, PlaybackState } from "../../audio/Playback";
import { type VoiceMessageRecording } from "../../audio/VoiceMessageRecording";
import { TrimRange, trimOggOpus } from "./oggOpusTrim";

/** "0:07.4" */
export function formatSeconds(seconds: number): string {
    const s = Math.max(0, seconds);
    const minutes = Math.floor(s / 60);
    const rest = (s - minutes * 60).toFixed(1).padStart(4, "0");
    return `${minutes}:${rest}`;
}

interface Props {
    recording: VoiceMessageRecording;
    onFinished: (trimmed?: boolean) => void;
}

/** PSST (R-2612, L2-07): move the start and the end of a recorded voice message before it is sent (min. 1 s). */
export default function VoiceTrimDialog({ recording, onFinished }: Props): JSX.Element {
    const duration = recording.durationSeconds;
    const amplitudes = useMemo(() => recording.amplitudes, [recording]);
    const [start, setStart] = useState(0);
    const [end, setEnd] = useState(duration);
    const [error, setError] = useState<string | null>(null);
    const [playing, setPlaying] = useState(false);
    const playback = useRef<Playback | null>(null);

    const range = useMemo(() => new TrimRange(duration, start, end), [duration, start, end]);

    useEffect(
        () => () => {
            playback.current?.destroy();
        },
        [],
    );

    const cut = (): { data: Uint8Array; duration: number } =>
        trimOggOpus(recording.psstRecordedData, range.start, range.end);

    const onPlay = async (): Promise<void> => {
        if (playing) {
            await playback.current?.stop();
            setPlaying(false);
            return;
        }
        try {
            playback.current?.destroy();
            const trimmed = cut();
            const p = new Playback(new Uint8Array(trimmed.data).buffer, range.slice(amplitudes));
            playback.current = p;
            await p.prepare();
            p.on(PlaybackState.Stopped, () => setPlaying(false));
            setPlaying(true);
            await p.play();
        } catch (e) {
            logger.warn("PSST (L2-07): playing the trimmed voice message failed", e);
            setError(_t("psst_media|voice_trim_failed"));
            setPlaying(false);
        }
    };

    const onApply = (): void => {
        if (range.isFullRange) {
            onFinished(false);
            return;
        }
        try {
            const trimmed = cut();
            recording.psstReplaceWithTrimmed(trimmed.data, trimmed.duration, range.slice(amplitudes));
            onFinished(true);
        } catch (e) {
            logger.warn("PSST (L2-07): trimming the voice message failed", e);
            setError(_t("psst_media|voice_trim_failed"));
        }
    };

    const bars = useMemo(() => {
        const values = amplitudes.length ? amplitudes : [0.2];
        const out: Array<{ id: string; value: number; t: number }> = [];
        for (let i = 0; i < values.length; i++) {
            out.push({ id: `bar${i}`, value: values[i], t: ((i + 0.5) / values.length) * duration });
        }
        return out;
    }, [amplitudes, duration]);
    return (
        <BaseDialog
            className="psst_VoiceTrimDialog"
            title={_t("psst_media|voice_trim_title")}
            onFinished={() => onFinished()}
        >
            <p className="psst_hint">{_t("psst_media|voice_trim_hint")}</p>
            <div className="psst_VoiceTrim_waveform" aria-hidden="true">
                {bars.map((bar) => {
                    const inside = bar.t >= range.start && bar.t <= range.end;
                    return (
                        <span
                            key={bar.id}
                            className={inside ? "psst_VoiceTrim_bar psst_VoiceTrim_bar_on" : "psst_VoiceTrim_bar"}
                            style={{ height: `${Math.max(8, Math.round(bar.value * 100))}%` }}
                        />
                    );
                })}
            </div>
            <label className="psst_VoiceTrim_slider">
                <span>{_t("psst_media|voice_trim_start_a11y")}</span>
                <input
                    type="range"
                    min={0}
                    max={duration}
                    step={0.05}
                    value={range.start}
                    aria-label={_t("psst_media|voice_trim_start_a11y")}
                    onChange={(e) => setStart(Math.min(Number(e.target.value), range.end - range.effectiveMinLength))}
                />
            </label>
            <label className="psst_VoiceTrim_slider">
                <span>{_t("psst_media|voice_trim_end_a11y")}</span>
                <input
                    type="range"
                    min={0}
                    max={duration}
                    step={0.05}
                    value={range.end}
                    aria-label={_t("psst_media|voice_trim_end_a11y")}
                    onChange={(e) => setEnd(Math.max(Number(e.target.value), range.start + range.effectiveMinLength))}
                />
            </label>
            <p>
                {_t("psst_media|voice_trim_length", { length: formatSeconds(range.length) })} (
                {formatSeconds(range.start)} – {formatSeconds(range.end)})
            </p>
            <AccessibleButton kind="secondary" onClick={onPlay}>
                {playing ? _t("psst_media|voice_trim_stop") : _t("psst_media|voice_trim_play")}
            </AccessibleButton>
            {error && <p className="psst_error">{error}</p>}
            <DialogButtons
                primaryButton={_t("psst_media|voice_trim_apply")}
                onPrimaryButtonClick={onApply}
                primaryDisabled={!range.canTrim}
                cancelButton={_t("action|cancel")}
                onCancel={() => onFinished(false)}
            />
        </BaseDialog>
    );
}
