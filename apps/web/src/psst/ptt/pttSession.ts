/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701, F): the walkie-talkie session of this client (at most one at a time).
 *
 * - Join: silence the PTT room (room push rule `{"actions":[]}`), join it (restricted to the parent's members), then
 *   join its MatrixRTC session through the app's existing Element Call integration (the same widget, E2EE, foci and
 *   LiveKit as group calls), voice only, lobby skipped, microphone muted (`io.element.device_mute`). The call UI is
 *   not shown: `PsstPttHost` keeps the widget in a 1 px hidden tile.
 * - Floor: `eu.macet.psst.ptt_floor` take / release events (encrypted like every event of the room), with local tones,
 *   the 60 s limit and the conflict rule of `PttFloorModel`; after a take the iOS wake request.
 * - Leave: hang up and leave the PTT room — except for its creator, who keeps it joinable (see `isRoomCreator`). Also when an
 *   admin turns the walkie-talkie off (or points it to another PTT room) while connected.
 */

import {
    ClientEvent,
    type MatrixClient,
    type MatrixEvent,
    MatrixEventEvent,
    type Room,
    RoomEvent,
    RoomStateEvent,
    TypedEventEmitter,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";
import { MatrixRTCSessionEvent, type MatrixRTCSession } from "matrix-js-sdk/src/matrixrtc";
import { type ClientWidgetApi, type IWidgetApiRequest } from "matrix-widget-api";

import { CallEvent, ConnectionState, ElementCall } from "../../models/Call";
import { CallStore, CallStoreEvent } from "../../stores/CallStore";
import ActiveWidgetStore from "../../stores/ActiveWidgetStore";
import { ElementWidgetActions } from "../../stores/widgets/ElementWidgetActions";
import { PsstNicknameStore } from "../contacts/nicknameStore";
import { viaServerOf } from "../communities/communities";
import {
    parsePttFloor,
    pttFloorContent,
    PSST_PTT_FLOOR_TYPE,
    PSST_PTT_MAX_TRANSMISSION_MS,
    PSST_PTT_STATE_TYPE,
} from "./pttCodec";
import { PttFloorModel, pressOutcome, PTT_TAKE_SLACK_MS, type PttTake } from "./pttFloor";
import { activePttRoomIdOf, isRoomCreator, sendPttWake, silencePttRoom } from "./pttRooms";
import { playPttTone, primePttTones, type PttTone } from "./pttTones";

export type PttPhase = "idle" | "joining" | "connected" | "error";
export type PttErrorKind = "join" | "unsupported" | "call";

export interface PttView {
    phase: PttPhase;
    parentRoomId: string | null;
    pttRoomId: string | null;
    /** We hold the floor and the microphone is on. */
    transmitting: boolean;
    /** Who holds the floor (also ourselves while transmitting). */
    holderId: string | null;
    /** The last press found the floor busy (cleared on the next change). */
    busy: boolean;
    error: PttErrorKind | null;
}

export const PTT_UPDATE = "psst_ptt_update";

const IDLE: PttView = {
    phase: "idle",
    parentRoomId: null,
    pttRoomId: null,
    transmitting: false,
    holderId: null,
    busy: false,
    error: null,
};

const CONNECT_TIMEOUT_MS = 30_000;
/**
 * PSST (R-2701, F): how long leaving waits for Element Call to hang up. Element Call leaves the session and then asks to be
 * closed (`io.element.close`) without answering our hang-up request, so `ElementCall.disconnect()` alone waits ~16 s.
 */
const HANGUP_WAIT_MS = 5_000;

/** The parts of the environment the session uses, replaceable in tests. */
export interface PttSessionDeps {
    now: () => number;
    playTone: (tone: PttTone) => void;
    wake: (client: MatrixClient, pttRoomId: string) => void;
}

export class PsstPttSession extends TypedEventEmitter<typeof PTT_UPDATE, { [PTT_UPDATE]: () => void }> {
    private static _instance: PsstPttSession | null = null;
    public static get instance(): PsstPttSession {
        this._instance ??= new PsstPttSession();
        return this._instance;
    }

    private _view: PttView = IDLE;
    private client: MatrixClient | null = null;
    private _call: ElementCall | null = null;
    private widgetApi: ClientWidgetApi | null = null;
    private rtcSession: MatrixRTCSession | null = null;
    private readonly floor = new PttFloorModel();
    private seq = 0;
    private mySeq: number | null = null;
    private wantMic = false;
    private micAttempt = 0;
    private transmitTimer: number | undefined;
    private tickTimer: number | undefined;
    private remoteHolder: string | null = null;
    /** Bumped on every join / leave, so that a join still in progress notices it was superseded. */
    private generation = 0;

    public constructor(
        private readonly deps: PttSessionDeps = {
            now: () => Date.now(),
            playTone: playPttTone,
            wake: (client, roomId) => sendPttWake(client, roomId),
        },
    ) {
        super();
    }

    public get view(): PttView {
        return this._view;
    }

    /** The Element Call of the PTT room while joining / connected (rendered hidden by `PsstPttHost`). */
    public get call(): ElementCall | null {
        return this._call;
    }

    public get pttRoom(): Room | null {
        return this._view.pttRoomId ? (this.client?.getRoom(this._view.pttRoomId) ?? null) : null;
    }

    private set(patch: Partial<PttView>): void {
        this._view = { ...this._view, ...patch };
        this.emit(PTT_UPDATE);
    }

    private myUserId(): string {
        return this.client?.getUserId() ?? "";
    }

    /** "Hovorí <name>": the custom name, else the display name in the parent (or the PTT room), else the ID. */
    public displayName(userId: string): string {
        const custom = PsstNicknameStore.instance.nickname(userId);
        if (custom) return custom;
        const parent = this._view.parentRoomId ? this.client?.getRoom(this._view.parentRoomId) : null;
        return parent?.getMember(userId)?.name ?? this.pttRoom?.getMember(userId)?.name ?? userId;
    }

    // ---- join / leave ----

    public async join(client: MatrixClient, parent: Room): Promise<void> {
        if (this._view.parentRoomId === parent.roomId && this._view.phase !== "idle" && this._view.phase !== "error") {
            return;
        }
        await this.leave();
        const pttRoomId = activePttRoomIdOf(parent);
        if (!pttRoomId) return;
        const generation = ++this.generation;
        this.client = client;
        primePttTones();
        this._view = { ...IDLE, phase: "joining", parentRoomId: parent.roomId, pttRoomId };
        this.emit(PTT_UPDATE);
        if (ElementCall.usesReactComponent) {
            this.set({ phase: "error", error: "unsupported" });
            return;
        }
        try {
            // 1. floor events never notify; then join the PTT room (restricted to the parent's members)
            await silencePttRoom(client, pttRoomId).catch((e) => logger.warn("psst ptt: push rule failed", e));
            if (client.getRoom(pttRoomId)?.getMyMembership() !== KnownMembership.Join) {
                await client.joinRoom(pttRoomId, { viaServers: [viaServerOf(client.getSafeUserId())] });
            }
            const room = await waitForJoinedRoom(client, pttRoomId);
            if (generation !== this.generation) return;

            // 2. the MatrixRTC session through Element Call: other calls end first (one call at a time)
            await disconnectOtherCalls(pttRoomId);
            ElementCall.create(room);
            const call = CallStore.instance.getCall(pttRoomId);
            if (!(call instanceof ElementCall)) throw new Error("no Element Call for the PTT room");
            this._call = call;
            call.presented = true;
            call.on(CallEvent.ConnectionState, this.onConnectionState);
            call.on(CallEvent.Close, this.onCallClosed);
            call.on(CallEvent.Destroy, this.onCallClosed);
            this.listenToRoom(room);
            CallStore.instance.on(CallStoreEvent.ConnectedCalls, this.onConnectedCalls);
            const started = call.start({ skipLobby: true, voiceOnly: true });
            this.emit(PTT_UPDATE); // PsstPttHost renders the (hidden) widget now
            const widgetApi = await started;
            if (generation !== this.generation) return;
            if (widgetApi) this.attachWidget(widgetApi);
            await waitForConnected(call);
            if (generation !== this.generation) return;
            this.set({ phase: "connected" });
            this.recompute();
            this.checkParentState(); // turned off while joining
        } catch (e) {
            logger.warn("psst ptt: joining failed", e);
            if (generation !== this.generation) return;
            await this.teardown(false);
            this.set({ ...IDLE, phase: "error", error: "join", parentRoomId: parent.roomId, pttRoomId });
        }
    }

    /** Hang up and leave the PTT room (its creator stays in it, so that the other members can still join). */
    public async leave(): Promise<void> {
        if (this._view.phase === "idle" && !this._call) return;
        this.generation++;
        if (this._view.transmitting) this.releaseFloor(false);
        const pttRoomId = this._view.pttRoomId;
        const client = this.client;
        // The bar shows "disconnected" at once; the hang-up finishes in the background.
        this._view = IDLE;
        this.emit(PTT_UPDATE);
        await this.teardown(true);
        const room = pttRoomId ? client?.getRoom(pttRoomId) : null;
        if (client && room?.getMyMembership() === KnownMembership.Join && !isRoomCreator(room, client.getUserId())) {
            await client.leave(room.roomId).catch((e) => logger.warn("psst ptt: leaving the PTT room failed", e));
        }
    }

    /** Clears the session without network calls (logout). */
    public reset(): void {
        this.generation++;
        void this.teardown(false);
        this._view = IDLE;
        this.client = null;
        this.emit(PTT_UPDATE);
    }

    private async teardown(hangUp: boolean): Promise<void> {
        window.clearTimeout(this.transmitTimer);
        window.clearInterval(this.tickTimer);
        this.transmitTimer = undefined;
        this.tickTimer = undefined;
        this.unlistenToRoom();
        CallStore.instance.off(CallStoreEvent.ConnectedCalls, this.onConnectedCalls);
        this.detachWidget();
        const call = this._call;
        this._call = null;
        this.wantMic = false;
        this.mySeq = null;
        this.remoteHolder = null;
        this.floor.clear();
        if (call) {
            call.off(CallEvent.ConnectionState, this.onConnectionState);
            call.off(CallEvent.Close, this.onCallClosed);
            call.off(CallEvent.Destroy, this.onCallClosed);
            if (hangUp && call.connectionState === ConnectionState.Connected) {
                await hangUpCall(call);
            }
            call.presented = false;
            ActiveWidgetStore.instance.destroyPersistentWidget(call.widget.id, call.roomId);
        }
        this.emit(PTT_UPDATE); // PsstPttHost drops the widget
    }

    private readonly onConnectionState = (state: ConnectionState): void => {
        if (state === ConnectionState.Disconnected && this._view.phase === "connected") {
            // Hung up elsewhere (another call took over, the widget died): leave cleanly.
            void this.leave();
        }
    };

    /** One call at a time: another call connecting ends the walkie-talkie. */
    private readonly onConnectedCalls = (calls: Set<{ roomId: string }>): void => {
        if ([...calls].some((c) => c.roomId !== this._view.pttRoomId)) void this.leave();
    };

    private readonly onCallClosed = (): void => {
        if (this._view.phase === "connected") void this.leave();
    };

    // ---- the microphone (Element Call's mute through the widget API) ----

    private attachWidget(widgetApi: ClientWidgetApi): void {
        this.widgetApi = widgetApi;
        widgetApi.on(`action:${ElementWidgetActions.DeviceMute}`, this.onWidgetDeviceMute);
        this.applyMic();
    }

    private detachWidget(): void {
        this.widgetApi?.off(`action:${ElementWidgetActions.DeviceMute}`, this.onWidgetDeviceMute);
        this.widgetApi = null;
    }

    /** Element Call reports its mute state (ElementCall acks it): we re-assert ours when it differs. */
    private readonly onWidgetDeviceMute = (ev: CustomEvent<IWidgetApiRequest>): void => {
        const audio = (ev.detail?.data as { audio_enabled?: unknown } | undefined)?.audio_enabled;
        if (typeof audio === "boolean" && audio !== this.wantMic) this.applyMic();
    };

    /** Asks Element Call to (un)mute; retries until it confirms, since its devices may not be ready at first. */
    private applyMic(): void {
        const api = this.widgetApi;
        if (!api) return;
        const want = this.wantMic;
        const attempt = ++this.micAttempt;
        const send = (tries: number): void => {
            api.transport
                .send<{ audio_enabled: boolean; video_enabled: boolean }, { audio_enabled?: boolean }>(
                    ElementWidgetActions.DeviceMute,
                    { audio_enabled: want, video_enabled: false },
                )
                .then((reply) => {
                    if (attempt !== this.micAttempt || this.widgetApi !== api) return;
                    if (reply?.audio_enabled !== want && tries < 40) window.setTimeout(() => send(tries + 1), 250);
                })
                .catch((e) => {
                    if (attempt !== this.micAttempt || this.widgetApi !== api) return;
                    if (tries < 40) window.setTimeout(() => send(tries + 1), 250);
                    else logger.warn("psst ptt: setting the microphone failed", e);
                });
        };
        send(0);
    }

    // ---- the floor ----

    private listenToRoom(room: Room): void {
        const client = this.client!;
        client.on(RoomEvent.Timeline, this.onTimeline);
        client.on(MatrixEventEvent.Decrypted, this.onEvent);
        client.on(ClientEvent.Room, this.onRoom);
        client.on(RoomStateEvent.Events, this.onStateEvent);
        room.on(RoomEvent.LocalEchoUpdated, this.onEvent);
        this.rtcSession = client.matrixRTC.getRoomSession(room);
        this.rtcSession.on(MatrixRTCSessionEvent.MembershipsChanged, this.onMemberships);
        for (const ev of room.getLiveTimeline().getEvents()) this.onEvent(ev);
        this.tickTimer = window.setInterval(() => this.recompute(), 1000);
    }

    private unlistenToRoom(): void {
        const client = this.client;
        client?.off(RoomEvent.Timeline, this.onTimeline);
        client?.off(MatrixEventEvent.Decrypted, this.onEvent);
        client?.off(ClientEvent.Room, this.onRoom);
        client?.off(RoomStateEvent.Events, this.onStateEvent);
        this.pttRoom?.off(RoomEvent.LocalEchoUpdated, this.onEvent);
        this.rtcSession?.off(MatrixRTCSessionEvent.MembershipsChanged, this.onMemberships);
        this.rtcSession = null;
    }

    private readonly onRoom = (): void => this.recompute();

    private readonly onStateEvent = (ev: MatrixEvent): void => {
        if (ev.getRoomId() === this._view.parentRoomId && ev.getType() === PSST_PTT_STATE_TYPE) this.checkParentState();
    };

    /** Turned off by an admin (or moved to another PTT room): disconnect, the bar is gone. */
    private checkParentState(): void {
        const { phase, parentRoomId, pttRoomId } = this._view;
        if (phase !== "connected" && phase !== "joining") return;
        const parent = parentRoomId ? this.client?.getRoom(parentRoomId) : null;
        if (!parent || activePttRoomIdOf(parent) === pttRoomId) return;
        logger.info("psst ptt: the walkie-talkie was turned off, disconnecting");
        void this.leave();
    }
    private readonly onMemberships = (): void => this.recompute();
    private readonly onTimeline = (ev: MatrixEvent): void => this.onEvent(ev);

    private readonly onEvent = (ev: MatrixEvent): void => {
        if (ev.getRoomId() !== this._view.pttRoomId || ev.getType() !== PSST_PTT_FLOOR_TYPE) return;
        const floor = parsePttFloor(ev.getContent());
        const sender = ev.getSender();
        if (!floor || !sender) return;
        const me = this.myUserId();
        // Our own take: the local time until the remote echo brings `origin_server_ts`.
        const ts = sender === me && ev.status !== null ? this.deps.now() : ev.getTs();
        if (this.deps.now() - ts > PSST_PTT_MAX_TRANSMISSION_MS + PTT_TAKE_SLACK_MS && floor.action === "take") return;
        this.floor.apply({ sender, action: floor.action, seq: floor.seq, ts });
        this.recompute();
    };

    private isActive = (userId: string): boolean => {
        if (userId === this.myUserId() && this._view.transmitting) return true;
        return !!this.rtcSession?.memberships.some((m) => m.sender === userId);
    };

    public currentHolder(): PttTake | null {
        return this.floor.holder(this.deps.now(), this.isActive);
    }

    private recompute(): void {
        if (this._view.phase !== "connected" && this._view.phase !== "joining") return;
        const me = this.myUserId();
        const holder = this.currentHolder();
        if (this._view.transmitting && holder && holder.userId !== me) {
            // Conflict lost (an earlier take): mute at once, busy tone, release.
            this.releaseFloor(false);
            this.deps.playTone("busy");
            this.remoteHolder = holder.userId; // no start tone on top of the busy tone
            this.set({ busy: true });
            return this.recompute();
        }
        const remote = holder && holder.userId !== me ? holder.userId : null;
        if (remote !== this.remoteHolder) {
            if (remote) this.deps.playTone("start");
            else this.deps.playTone("end");
            this.remoteHolder = remote;
        }
        const holderId = holder?.userId ?? null;
        if (holderId !== this._view.holderId) this.set({ holderId, busy: holderId ? this._view.busy : false });
    }

    /** Talk button / Space pressed. */
    public press(): void {
        if (this._view.phase !== "connected" || this._view.transmitting || !this.client) return;
        const me = this.myUserId();
        if (pressOutcome(this.currentHolder(), me) === "busy") {
            this.deps.playTone("busy");
            this.set({ busy: true });
            return;
        }
        const seq = ++this.seq;
        this.mySeq = seq;
        this.floor.apply({ sender: me, action: "take", seq, ts: this.deps.now() });
        this.wantMic = true;
        this.applyMic();
        this.deps.playTone("start");
        this.set({ transmitting: true, holderId: me, busy: false });
        const client = this.client;
        const pttRoomId = this._view.pttRoomId!;
        client
            .sendEvent(pttRoomId, PSST_PTT_FLOOR_TYPE as never, pttFloorContent("take", seq) as never)
            .then(() => this.deps.wake(client, pttRoomId))
            .catch((e) => {
                logger.warn("psst ptt: sending the take failed", e);
                if (this.mySeq === seq && this._view.transmitting) this.release();
            });
        window.clearTimeout(this.transmitTimer);
        this.transmitTimer = window.setTimeout(() => this.release(), PSST_PTT_MAX_TRANSMISSION_MS);
    }

    /** Talk button / Space released (or the 60 s limit). */
    public release(): void {
        if (!this._view.transmitting) return;
        this.releaseFloor(true);
        this.recompute();
    }

    private releaseFloor(endTone: boolean): void {
        window.clearTimeout(this.transmitTimer);
        this.transmitTimer = undefined;
        this.wantMic = false;
        this.applyMic();
        const seq = this.mySeq;
        const me = this.myUserId();
        this.mySeq = null;
        if (seq !== null) {
            this.floor.apply({ sender: me, action: "release", seq, ts: this.deps.now() });
            const pttRoomId = this._view.pttRoomId;
            if (pttRoomId && this.client) {
                this.client
                    .sendEvent(pttRoomId, PSST_PTT_FLOOR_TYPE as never, pttFloorContent("release", seq) as never)
                    .catch((e) => logger.warn("psst ptt: sending the release failed", e));
            }
        }
        if (endTone) this.deps.playTone("end");
        this._view = { ...this._view, transmitting: false, holderId: null };
        this.emit(PTT_UPDATE);
    }

    /** For tests: start as connected to a PTT room without a call. */
    public connectForTest(
        client: MatrixClient,
        parentRoomId: string,
        pttRoomId: string,
        session: MatrixRTCSession,
    ): void {
        this.client = client;
        this.rtcSession = session;
        this._view = { ...IDLE, phase: "connected", parentRoomId, pttRoomId };
    }

    /** For tests: a state event of the parent arrived. */
    public handleStateEventForTest(ev: MatrixEvent): void {
        this.onStateEvent(ev);
    }

    /** For tests: feed a floor event. */
    public handleEventForTest(ev: MatrixEvent): void {
        this.onEvent(ev);
    }
}

async function waitForJoinedRoom(client: MatrixClient, roomId: string): Promise<Room> {
    const deadline = Date.now() + 15_000;
    for (;;) {
        const room = client.getRoom(roomId);
        if (
            room &&
            room.getMyMembership() === KnownMembership.Join &&
            room.currentState.getStateEvents("m.room.create", "")
        ) {
            return room;
        }
        if (Date.now() > deadline) throw new Error("the PTT room did not arrive");
        await new Promise((r) => window.setTimeout(r, 200));
    }
}

async function waitForConnected(call: ElementCall): Promise<void> {
    if (call.connectionState === ConnectionState.Connected) return;
    await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            call.off(CallEvent.ConnectionState, onState);
            reject(new Error("the walkie-talkie call did not connect"));
        }, CONNECT_TIMEOUT_MS);
        const onState = (state: ConnectionState): void => {
            if (state !== ConnectionState.Connected) return;
            window.clearTimeout(timer);
            call.off(CallEvent.ConnectionState, onState);
            resolve();
        };
        call.on(CallEvent.ConnectionState, onState);
    });
}

/** Hangs up; done when Element Call closes itself (it does not answer the hang-up request) or after a few seconds. */
export async function hangUpCall(call: ElementCall, waitMs = HANGUP_WAIT_MS): Promise<void> {
    let done: () => void = () => {};
    const closed = new Promise<void>((resolve) => {
        done = resolve;
        call.once(CallEvent.Close, done);
        call.once(CallEvent.Destroy, done);
    });
    const timer = window.setTimeout(done, waitMs);
    try {
        await Promise.race([call.disconnect().catch((e) => logger.warn("psst ptt: hanging up failed", e)), closed]);
    } finally {
        window.clearTimeout(timer);
        call.off(CallEvent.Close, done);
        call.off(CallEvent.Destroy, done);
    }
}

/** Ends the user's other calls, as joining a group call does (only one call is kept on screen). */
export async function disconnectOtherCalls(exceptRoomId: string): Promise<void> {
    const others = [...CallStore.instance.connectedCalls].filter((c) => c.roomId !== exceptRoomId);
    await Promise.all(others.map((c) => c.disconnect().catch((e) => logger.warn("psst ptt: hanging up failed", e))));
}
