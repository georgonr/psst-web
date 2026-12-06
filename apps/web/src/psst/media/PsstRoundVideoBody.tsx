/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701): a round video message plays inline in the timeline, like iOS PsstRoundVideo: a circle with the
 * thumbnail, tap (click / Enter / Space) plays with sound and taps again pause, a ring around it shows the progress
 * and the remaining time is shown under the play mark. Used by VideoBodyFactory for every timeline (modern, bubble
 * and IRC layouts, threads, channel posts and their comments, search results). In a reply preview (`compact`) it is
 * a small static circle, because the whole reply is a link.
 */

import React, { type JSX, useCallback, useEffect, useRef, useState } from "react";
import { type MatrixEvent } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";
import { PauseSolidIcon, PlaySolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";

import { _t } from "../../languageHandler";
import { type MediaEventHelper } from "../../utils/MediaEventHelper";
import { useMediaVisible } from "../../hooks/useMediaVisible";
import { formatClock, ringDashOffset, roundVideoDurationSeconds, roundVideoProgress } from "./roundVideo";

/** The ring is drawn in a 100×100 viewBox. */
const RING_RADIUS = 48;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

interface Props {
    mxEvent: MatrixEvent;
    mediaEventHelper: MediaEventHelper;
    /** No playback (e.g. while the event is being edited or in a preview). */
    inhibitInteraction?: boolean;
    /** A small static circle (reply previews pass a small maxImageHeight). */
    compact?: boolean;
    /** Side in px for the compact circle. */
    compactSize?: number;
}

export default function PsstRoundVideoBody({
    mxEvent,
    mediaEventHelper,
    inhibitInteraction,
    compact,
    compactSize = 48,
}: Props): JSX.Element {
    const [mediaVisible, setMediaVisible] = useMediaVisible(mxEvent);
    const [poster, setPoster] = useState<string | null>(null);
    const [src, setSrc] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [error, setError] = useState(false);
    const [remaining, setRemaining] = useState<number>(() =>
        roundVideoDurationSeconds(undefined, mxEvent.getContent()["info"]?.["duration"]),
    );
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const ringRef = useRef<SVGCircleElement | null>(null);
    const raf = useRef<number | null>(null);
    const wantPlay = useRef(false);

    const infoDuration = mxEvent.getContent()["info"]?.["duration"];

    // The thumbnail (decrypted for encrypted rooms) as the poster, once media may be shown.
    useEffect(() => {
        if (!mediaVisible) return;
        const content = mxEvent.getContent();
        const info = content["info"];
        if (!info?.["thumbnail_file"] && !info?.["thumbnail_url"]) return;
        let cancelled = false;
        mediaEventHelper.thumbnailUrl.value
            .then((url) => {
                if (!cancelled) setPoster(url);
            })
            .catch((e) => logger.warn("PSST (R-2701): round video thumbnail failed", e));
        return () => {
            cancelled = true;
        };
    }, [mediaVisible, mxEvent, mediaEventHelper]);

    const setRing = useCallback((progress: number): void => {
        ringRef.current?.setAttribute("stroke-dashoffset", String(ringDashOffset(progress, RING_CIRCUMFERENCE)));
    }, []);

    const stopTicker = useCallback((): void => {
        if (raf.current !== null) cancelAnimationFrame(raf.current);
        raf.current = null;
    }, []);

    const startTicker = useCallback((): void => {
        const frame = (): void => {
            const video = videoRef.current;
            if (!video) return;
            const duration = roundVideoDurationSeconds(video.duration, infoDuration);
            setRing(roundVideoProgress(video.currentTime, duration));
            raf.current = requestAnimationFrame(frame);
        };
        frame();
    }, [infoDuration, setRing]);

    useEffect(() => stopTicker, [stopTicker]);

    // Play as soon as the source we fetched for a tap is attached.
    useEffect(() => {
        const video = videoRef.current;
        if (!src || !video || !wantPlay.current) return;
        wantPlay.current = false;
        video.play().catch((e) => {
            logger.warn("PSST (R-2701): round video play failed", e);
            setPlaying(false);
        });
    }, [src]);

    const onActivate = async (): Promise<void> => {
        if (inhibitInteraction || compact) return;
        if (!mediaVisible) {
            setMediaVisible(true);
            return;
        }
        const video = videoRef.current;
        if (!video || loading) return;
        if (playing) {
            video.pause();
            return;
        }
        if (src) {
            video.play().catch((e) => logger.warn("PSST (R-2701): round video play failed", e));
            return;
        }
        setLoading(true);
        setError(false);
        try {
            const url = await mediaEventHelper.sourceUrl.value;
            if (!url) throw new Error("no source");
            wantPlay.current = true;
            setSrc(url);
        } catch (e) {
            logger.warn("PSST (R-2701): round video could not be loaded", e);
            setError(true);
        } finally {
            setLoading(false);
        }
    };

    const updateRemaining = (): void => {
        const video = videoRef.current;
        if (!video) return;
        const duration = roundVideoDurationSeconds(video.duration, infoDuration);
        if (duration > 0) setRemaining(Math.max(0, duration - video.currentTime));
    };

    if (compact) {
        return (
            <span
                className="mx_MVideoBody psst_RoundVideo psst_RoundVideoBody psst_RoundVideoBody_compact"
                style={{ width: compactSize, height: compactSize }}
                data-testid="psst-round-video"
            >
                {mediaVisible && poster ? <img className="psst_RoundVideoBody_poster" src={poster} alt="" /> : null}
            </span>
        );
    }

    let label: string;
    if (!mediaVisible) label = _t("psst_media|round_video_show");
    else if (playing) label = _t("psst_media|round_video_pause");
    else label = _t("psst_media|round_video_play");

    return (
        <div className="mx_MVideoBody psst_RoundVideo psst_RoundVideoBody" data-testid="psst-round-video">
            <button
                type="button"
                className={
                    "psst_RoundVideoBody_circle" +
                    (playing ? " psst_RoundVideoBody_playing" : "") +
                    (loading ? " psst_RoundVideoBody_loading" : "")
                }
                aria-label={label}
                aria-pressed={mediaVisible ? playing : undefined}
                disabled={inhibitInteraction}
                onClick={() => void onActivate()}
            >
                {mediaVisible ? (
                    <video
                        ref={videoRef}
                        className="psst_RoundVideoBody_video"
                        src={src ?? undefined}
                        poster={poster ?? undefined}
                        preload="none"
                        playsInline
                        disablePictureInPicture
                        onPlay={() => {
                            setPlaying(true);
                            stopTicker();
                            startTicker();
                        }}
                        onPause={() => {
                            setPlaying(false);
                            stopTicker();
                        }}
                        onEnded={() => {
                            setPlaying(false);
                            stopTicker();
                            setRing(0);
                            const video = videoRef.current;
                            if (video) video.currentTime = 0;
                            setRemaining(roundVideoDurationSeconds(video?.duration, infoDuration));
                        }}
                        onTimeUpdate={updateRemaining}
                        onLoadedMetadata={updateRemaining}
                        onError={() => {
                            if (src) setError(true);
                        }}
                    />
                ) : null}
                <svg className="psst_RoundVideoBody_ring" viewBox="0 0 100 100" aria-hidden="true">
                    <circle className="psst_RoundVideoBody_track" cx="50" cy="50" r={RING_RADIUS} />
                    <circle
                        ref={ringRef}
                        className="psst_RoundVideoBody_progress"
                        cx="50"
                        cy="50"
                        r={RING_RADIUS}
                        strokeDasharray={RING_CIRCUMFERENCE}
                        strokeDashoffset={RING_CIRCUMFERENCE}
                        transform="rotate(-90 50 50)"
                    />
                </svg>
                {!playing ? (
                    <span className="psst_RoundVideoBody_overlay" aria-hidden="true">
                        <span className="psst_RoundVideoBody_icon">
                            <PlaySolidIcon />
                        </span>
                        {!mediaVisible ? (
                            <span className="psst_RoundVideoBody_label">{_t("timeline|m.video|show_video")}</span>
                        ) : remaining > 0 ? (
                            <span className="psst_RoundVideoBody_label">{formatClock(remaining)}</span>
                        ) : null}
                    </span>
                ) : (
                    <span className="psst_RoundVideoBody_pauseHint" aria-hidden="true">
                        <PauseSolidIcon />
                    </span>
                )}
            </button>
            {error ? <p className="psst_error">{_t("psst_media|round_video_error")}</p> : null}
        </div>
    );
}
