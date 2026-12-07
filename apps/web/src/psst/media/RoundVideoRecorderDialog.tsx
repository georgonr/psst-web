/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

import React, { type JSX, useCallback, useEffect, useRef, useState } from "react";
import { type IEventRelation, type Room } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import DialogButtons from "../../components/views/elements/DialogButtons";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import ContentMessages from "../../ContentMessages";
import SdkConfig from "../../SdkConfig";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import {
    ROUND_VIDEO_AUDIO_BPS,
    ROUND_VIDEO_MAX_MS,
    ROUND_VIDEO_MIN_MS,
    ROUND_VIDEO_SIDE,
    ROUND_VIDEO_VIDEO_BPS,
    type RoundVideoRecordingBlocker,
    centerSquare,
    currentRecordingEnvironment,
    roundVideoRecordingSupport,
    roundVideoExtras,
    roundVideoFileName,
} from "./roundVideo";
import { formatSeconds } from "./VoiceTrimDialog";

/** The MP4 type this browser can record, or null (then round videos are only displayed here). */
export function roundVideoRecorderType(): string | null {
    // PSST (R-2701): one check shared with the composer button, which is hidden (with the reason) when it fails
    const support = roundVideoRecordingSupport(currentRecordingEnvironment());
    return support.supported ? support.mimeType : null;
}

/** PSST (R-2701): the reason round videos can't be recorded here, for the tooltip and the dialog. */
export function roundVideoBlockerText(blocker: RoundVideoRecordingBlocker, brand: string): string {
    switch (blocker) {
        case "no_camera":
            return _t("psst_media|round_video_blocker_no_camera");
        case "no_recorder":
            return _t("psst_media|round_video_blocker_no_recorder", { brand });
        case "no_crop":
            return _t("psst_media|round_video_blocker_no_crop", { brand });
        case "no_mp4":
            return _t("psst_media|round_video_unsupported", { brand });
    }
}

interface Props {
    room: Room;
    relation?: IEventRelation;
    onFinished: () => void;
}

type Phase =
    | { kind: "starting" }
    | { kind: "unsupported" }
    | { kind: "denied" }
    | { kind: "ready" }
    | { kind: "recording"; startedAt: number }
    | { kind: "preview"; blob: Blob; url: string; durationMs: number }
    | { kind: "error"; message: string };

/**
 * PSST (R-2612, L2-06): records a round video from the webcam — hold the button (or click to start / stop), at
 * most 60 s, shorter than 0.5 s is discarded. Square 384×384 MP4 (H.264 + AAC) cropped from the centre; the live
 * preview is mirrored, the recording is not (like iOS). Sent as an encrypted m.video with `info.circle`.
 */
/**
 * The record button: held with the pointer (down starts, up / leave stops), or toggled from the keyboard.
 *
 * PSST (R-2701): AccessibleButton consumes Space and Enter in its own key handlers and turns them into `onClick`, so
 * an `onKeyDown` here never ran and the keyboard could not record. Keyboard activation therefore arrives as an
 * `onClick` with a keyboard event; the pointer's own click (after down / up) is ignored.
 */
export function RoundVideoRecordButton({
    recording,
    disabled,
    onStart,
    onStop,
}: {
    recording: boolean;
    disabled: boolean;
    onStart: () => void;
    onStop: () => void;
}): JSX.Element {
    return (
        <AccessibleButton
            className={"psst_RoundVideo_record" + (recording ? " psst_RoundVideo_record_on" : "")}
            aria-label={_t("psst_media|round_video_record_a11y")}
            aria-pressed={recording}
            disabled={disabled}
            onPointerDown={onStart}
            onPointerUp={onStop}
            onPointerLeave={onStop}
            onClick={(e: React.SyntheticEvent) => {
                if (e.type === "click") return; // the pointer already started / stopped
                if (recording) onStop();
                else onStart();
            }}
        >
            {_t("psst_media|round_video_record_a11y")}
        </AccessibleButton>
    );
}

export default function RoundVideoRecorderDialog({ room, relation, onFinished }: Props): JSX.Element {
    const brand = SdkConfig.get().brand;
    const mimeType = useRef(roundVideoRecorderType());
    const [phase, setPhase] = useState<Phase>(mimeType.current ? { kind: "starting" } : { kind: "unsupported" });
    const [elapsed, setElapsed] = useState(0);
    const stream = useRef<MediaStream | null>(null);
    const liveVideo = useRef<HTMLVideoElement | null>(null);
    const canvas = useRef<HTMLCanvasElement | null>(null);
    const recorder = useRef<MediaRecorder | null>(null);
    const chunks = useRef<Blob[]>([]);
    const raf = useRef<number | null>(null);
    const stopTimer = useRef<number | null>(null);
    const startedAt = useRef(0);

    // Camera + microphone.
    useEffect(() => {
        if (!mimeType.current) return;
        let cancelled = false;
        navigator.mediaDevices
            .getUserMedia({
                video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
                audio: { channelCount: 1, echoCancellation: true },
            })
            .then((s) => {
                if (cancelled) {
                    s.getTracks().forEach((t) => t.stop());
                    return;
                }
                stream.current = s;
                if (liveVideo.current) {
                    liveVideo.current.srcObject = s;
                    void liveVideo.current.play().catch(() => {});
                }
                setPhase({ kind: "ready" });
            })
            .catch((e) => {
                logger.warn("PSST (L2-06): camera not available", e);
                setPhase(
                    e?.name === "NotAllowedError"
                        ? { kind: "denied" }
                        : { kind: "error", message: _t("psst_media|round_video_camera_unavailable") },
                );
            });
        return () => {
            cancelled = true;
            stream.current?.getTracks().forEach((t) => t.stop());
            if (raf.current !== null) cancelAnimationFrame(raf.current);
            if (stopTimer.current !== null) window.clearTimeout(stopTimer.current);
        };
    }, []);

    // Live clock while recording.
    useEffect(() => {
        if (phase.kind !== "recording") return;
        const timer = window.setInterval(() => setElapsed(Date.now() - phase.startedAt), 200);
        return () => window.clearInterval(timer);
    }, [phase]);

    // Free the preview URL.
    useEffect(() => {
        if (phase.kind !== "preview") return;
        const url = phase.url;
        return () => URL.revokeObjectURL(url);
    }, [phase]);

    const drawLoop = useCallback(() => {
        const frame = (): void => {
            const video = liveVideo.current;
            const ctx = canvas.current?.getContext("2d");
            if (video && ctx && video.videoWidth > 0) {
                const [sx, sy, side] = centerSquare(video.videoWidth, video.videoHeight);
                ctx.drawImage(video, sx, sy, side, side, 0, 0, ROUND_VIDEO_SIDE, ROUND_VIDEO_SIDE);
            }
            raf.current = requestAnimationFrame(frame);
        };
        frame();
    }, []);

    const stop = useCallback((): void => {
        if (stopTimer.current !== null) window.clearTimeout(stopTimer.current);
        stopTimer.current = null;
        if (recorder.current?.state === "recording") recorder.current.stop();
    }, []);

    const start = useCallback((): void => {
        const s = stream.current;
        const type = mimeType.current;
        if (!s || !type || !canvas.current || recorder.current?.state === "recording") return;
        if (raf.current === null) drawLoop();
        const output = canvas.current.captureStream(30);
        s.getAudioTracks().forEach((t) => output.addTrack(t));
        chunks.current = [];
        const r = new MediaRecorder(output, {
            mimeType: type,
            videoBitsPerSecond: ROUND_VIDEO_VIDEO_BPS,
            audioBitsPerSecond: ROUND_VIDEO_AUDIO_BPS,
        });
        r.ondataavailable = (e): void => {
            if (e.data.size > 0) chunks.current.push(e.data);
        };
        r.onstop = (): void => {
            const durationMs = Date.now() - startedAt.current;
            output.getVideoTracks().forEach((t) => t.stop());
            if (durationMs < ROUND_VIDEO_MIN_MS || chunks.current.length === 0) {
                setPhase({ kind: "ready" }); // accidental press: discarded
                return;
            }
            const blob = new Blob(chunks.current, { type: "video/mp4" });
            setPhase({ kind: "preview", blob, url: URL.createObjectURL(blob), durationMs });
        };
        recorder.current = r;
        startedAt.current = Date.now();
        r.start(1000);
        setElapsed(0);
        setPhase({ kind: "recording", startedAt: startedAt.current });
        stopTimer.current = window.setTimeout(stop, ROUND_VIDEO_MAX_MS);
    }, [drawLoop, stop]);

    const onSend = async (): Promise<void> => {
        if (phase.kind !== "preview") return;
        const limit = ContentMessages.sharedInstance().getUploadLimit();
        if (limit !== null && phase.blob.size > limit) {
            setPhase({ kind: "error", message: _t("psst_media|round_video_too_large") });
            return;
        }
        const file = new File([phase.blob], roundVideoFileName(), { type: "video/mp4" });
        onFinished();
        try {
            await ContentMessages.sharedInstance().sendContentToRoom(
                file,
                room.roomId,
                relation,
                MatrixClientPeg.safeGet(),
                undefined,
                undefined,
                roundVideoExtras(),
            );
        } catch (e) {
            logger.warn("PSST (L2-06): sending the round video failed", e);
        }
    };

    let body: JSX.Element;
    switch (phase.kind) {
        case "unsupported": {
            const support = roundVideoRecordingSupport(currentRecordingEnvironment());
            body = <p>{roundVideoBlockerText(support.supported ? "no_mp4" : support.blocker, brand)}</p>;
            break;
        }
        case "denied":
            body = <p>{_t("psst_media|round_video_permission_denied", { brand })}</p>;
            break;
        case "error":
            body = <p className="psst_error">{phase.message}</p>;
            break;
        case "preview":
            body = (
                <>
                    <video
                        className="psst_RoundVideo_circle"
                        src={phase.url}
                        autoPlay
                        loop
                        playsInline
                        controls={false}
                    />
                    <p>{_t("psst_media|round_video_preview", { duration: formatSeconds(phase.durationMs / 1000) })}</p>
                </>
            );
            break;
        default:
            body = (
                <>
                    <p className="psst_hint">
                        {phase.kind === "recording"
                            ? _t("psst_media|round_video_recording", {
                                  elapsed: formatSeconds(elapsed / 1000),
                                  max: formatSeconds(ROUND_VIDEO_MAX_MS / 1000),
                              })
                            : _t("psst_media|round_video_hold_hint", { seconds: ROUND_VIDEO_MAX_MS / 1000 })}
                    </p>
                    <RoundVideoRecordButton
                        recording={phase.kind === "recording"}
                        disabled={phase.kind === "starting"}
                        onStart={start}
                        onStop={stop}
                    />
                </>
            );
    }

    const showLive = phase.kind === "starting" || phase.kind === "ready" || phase.kind === "recording";
    return (
        <BaseDialog className="psst_RoundVideoDialog" title={_t("psst_media|round_video_new")} onFinished={onFinished}>
            <video
                ref={liveVideo}
                className="psst_RoundVideo_circle psst_RoundVideo_mirrored"
                style={{ display: showLive ? undefined : "none" }}
                muted
                playsInline
            />
            <canvas ref={canvas} width={ROUND_VIDEO_SIDE} height={ROUND_VIDEO_SIDE} style={{ display: "none" }} />
            {body}
            {phase.kind === "preview" ? (
                <DialogButtons
                    primaryButton={_t("psst_media|round_video_send")}
                    onPrimaryButtonClick={onSend}
                    cancelButton={_t("psst_media|round_video_retake")}
                    onCancel={() => setPhase({ kind: "ready" })}
                />
            ) : (
                <DialogButtons primaryButton={_t("action|close")} onPrimaryButtonClick={onFinished} hasCancel={false} />
            )}
        </BaseDialog>
    );
}
