/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-19): glue between the nickname sync engine and matrix-js-sdk.
 *
 * Where the names apply on web / desktop: the room name of 1:1 DMs without a room name (createMatrixClient
 * `roomNameGenerator` → room list, room header, spotlight, room list search), sender names in the timeline and the
 * member list (DisambiguatedProfileViewModel), the profile panel (PsstNicknameSection) and the psst local search.
 * A name never leaves the device in the clear: mentions, room names and invites keep the original name.
 */

import {
    type MatrixClient,
    type MatrixEvent,
    type Room,
    ClientEvent,
    Direction,
    EventType,
    KnownMembership,
    MatrixEventEvent,
    Preset,
    RoomEvent,
    Visibility,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { PSST_NICKNAMES_FIELD, PSST_PRIVATE_STORE_TYPE } from "./nicknames";
import { PsstNicknameStore, NICKNAMES_CHANGED } from "./nicknameStore";
import { PsstNicknameSync, type PrivateRoomState, type PrivateStoreBackend, type SnapshotLoad } from "./nicknameSync";
import { fetchAccountData, putAccountData, sleep, syncedAccountData } from "../common/matrixRaw";
import { _t } from "../../languageHandler";
import SdkConfig from "../../SdkConfig";
import DMRoomMap from "../../utils/DMRoomMap";
import defaultDispatcher from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type AfterForgetRoomPayload } from "../../dispatcher/payloads/AfterForgetRoomPayload";

function brand(): string {
    return SdkConfig.get().brand || "psst";
}

function otherMembers(room: Room, ownUserId: string): string[] {
    return room
        .getMembers()
        .filter(
            (m) =>
                m.userId !== ownUserId &&
                (m.membership === KnownMembership.Join || m.membership === KnownMembership.Invite),
        )
        .map((m) => m.userId);
}

export class MatrixPrivateStoreBackend implements PrivateStoreBackend {
    public readonly ownUserId: string;

    public constructor(private readonly client: MatrixClient) {
        this.ownUserId = client.getSafeUserId();
    }

    public fetchPointer(): ReturnType<PrivateStoreBackend["fetchPointer"]> {
        return fetchAccountData(this.client, PSST_PRIVATE_STORE_TYPE);
    }

    public localPointer(): Record<string, unknown> | undefined {
        return syncedAccountData(this.client, PSST_PRIVATE_STORE_TYPE);
    }

    public async writePointer(content: Record<string, unknown>): Promise<boolean> {
        try {
            await putAccountData(this.client, PSST_PRIVATE_STORE_TYPE, content);
            return true;
        } catch (e) {
            logger.warn("PSST (L2-19): writing the private store pointer failed", e);
            return false;
        }
    }

    public async createPrivateRoom(): Promise<string | null> {
        try {
            const { room_id: roomId } = await this.client.createRoom({
                name: _t("psst_contacts|store_room_name", { brand: brand() }),
                topic: _t("psst_contacts|store_room_topic", { brand: brand() }),
                preset: Preset.PrivateChat,
                visibility: Visibility.Private,
                invite: [],
                // End-to-end encrypted from creation.
                initial_state: [
                    { type: EventType.RoomEncryption, state_key: "", content: { algorithm: "m.megolm.v1.aes-sha2" } },
                ],
            });
            // Wait (up to ~10 s) for the sync to bring the new room, so the first names go out at once.
            for (let i = 0; i < 20 && !this.client.getRoom(roomId); i++) await sleep(500);
            return roomId;
        } catch (e) {
            logger.warn("PSST (L2-19): creating the private room failed", e);
            return null;
        }
    }

    public async state(roomId: string): Promise<PrivateRoomState> {
        const room = this.client.getRoom(roomId);
        if (!room) return "unknown";
        const membership = room.getMyMembership();
        if (membership === KnownMembership.Leave || membership === KnownMembership.Ban) return "unusable";
        if (membership !== KnownMembership.Join) return "unknown";
        // Only me (joined + invited): a room somebody else is in or invited to is not private any more.
        if (otherMembers(room, this.ownUserId).length > 0) return "unusable";
        const encrypted = await this.client.getCrypto()?.isEncryptionEnabledInRoom(roomId);
        if (encrypted) return "usable";
        // Without a create event the state is not loaded yet; with it and no encryption, the room is not private.
        return room.currentState.getStateEvents(EventType.RoomCreate, "") ? "unusable" : "unknown";
    }

    private async snapshotsIn(room: Room): Promise<{ contents: unknown[]; undecryptable: number }> {
        const contents: unknown[] = [];
        let undecryptable = 0;
        for (const event of room.getLiveTimeline().getEvents()) {
            if (event.getSender() !== this.ownUserId) continue;
            if (event.getWireType() !== EventType.RoomMessageEncrypted && event.getType() !== EventType.RoomMessage) {
                continue;
            }
            await this.client.decryptEventIfNeeded(event);
            if (event.isDecryptionFailure()) {
                undecryptable++;
                continue;
            }
            if (event.getType() !== EventType.RoomMessage) continue;
            const content = event.getContent();
            if (content[PSST_NICKNAMES_FIELD])
                contents.push({ type: event.getType(), sender: event.getSender(), content });
        }
        return { contents, undecryptable };
    }

    public async loadSnapshots(roomId: string): Promise<SnapshotLoad> {
        const room = this.client.getRoom(roomId);
        if (!room) return { kind: "failed" };
        try {
            let found = await this.snapshotsIn(room);
            // Each snapshot holds the whole map, so the newest readable one is enough; page back a little if none.
            for (let page = 0; found.contents.length === 0 && page < 3; page++) {
                if (!room.getLiveTimeline().getPaginationToken(Direction.Backward)) break;
                await this.client.scrollback(room, 50);
                found = await this.snapshotsIn(room);
            }
            if (found.contents.length === 0 && found.undecryptable > 0) return { kind: "undecryptable" };
            return { kind: "loaded", contents: found.contents };
        } catch (e) {
            logger.warn("PSST (L2-19): reading the private room failed", e);
            return { kind: "failed" };
        }
    }

    public async send(roomId: string, content: Record<string, unknown>): Promise<boolean> {
        const room = this.client.getRoom(roomId);
        // Last line of defence: the names only ever go into an encrypted room with nobody else in it.
        if (
            !room ||
            otherMembers(room, this.ownUserId).length > 0 ||
            !(await this.client.getCrypto()?.isEncryptionEnabledInRoom(roomId))
        ) {
            logger.error("PSST (L2-19): refusing to send custom names to a room that is not private and encrypted");
            return false;
        }
        try {
            await this.client.sendEvent(roomId, EventType.RoomMessage, content as never);
            return true;
        } catch (e) {
            logger.warn("PSST (L2-19): sending the custom names failed", e);
            return false;
        }
    }

    public observe(roomId: string, onSnapshot: (snapshot: unknown) => void): () => void {
        const delivered = new Set<string>();
        const consider = (event: MatrixEvent): void => {
            if (event.getRoomId() !== roomId || event.getSender() !== this.ownUserId) return;
            if (event.isBeingDecrypted() || event.isDecryptionFailure()) return;
            if (event.getType() !== EventType.RoomMessage) return;
            const id = event.getId();
            if (!id || delivered.has(id) || id.startsWith("~")) return;
            const content = event.getContent();
            if (!content[PSST_NICKNAMES_FIELD]) return;
            delivered.add(id);
            onSnapshot({ type: event.getType(), sender: event.getSender(), content });
        };
        const onTimeline = (event: MatrixEvent): void => consider(event);
        this.client.on(RoomEvent.Timeline, onTimeline);
        this.client.on(MatrixEventEvent.Decrypted, onTimeline);
        return () => {
            this.client.off(RoomEvent.Timeline, onTimeline);
            this.client.off(MatrixEventEvent.Decrypted, onTimeline);
        };
    }

    public noticeBody(): string {
        return _t("psst_contacts|store_notice_body", { brand: brand() });
    }
}

/** The running sync of the current session (null before login). */
export let psstNicknameSync: PsstNicknameSync | null = null;

/** Starts the custom names for a client; returns the stop function. */
export function startPsstContacts(client: MatrixClient): () => void {
    const store = PsstNicknameStore.instance;
    const sync = new PsstNicknameSync(store);
    psstNicknameSync = sync;

    store.dmPartnerResolver = (roomId: string): string | null => {
        const partner = DMRoomMap.shared()?.getUserIdForRoomId(roomId);
        const room = client.getRoom(roomId);
        if (!partner || !room) return null;
        const others = otherMembers(room, client.getSafeUserId());
        // Only a 1:1 DM (a DM with several people keeps its computed name).
        return others.length <= 1 ? partner : null;
    };

    // Names changed: recompute the names of DMs (room list, header) — the profile tiles listen to the store.
    let lastNames = "";
    let hiddenRoomId: string | null = null;
    const onChange = (): void => {
        // The private room became known: take it out of a room list built before (isRoomVisible keeps it out).
        const privateRoom = store.roomId ? client.getRoom(store.roomId) : null;
        if (privateRoom && privateRoom.roomId !== hiddenRoomId) {
            hiddenRoomId = privateRoom.roomId;
            defaultDispatcher.dispatch<AfterForgetRoomPayload>({ action: Action.AfterForgetRoom, room: privateRoom });
        }
        const names = JSON.stringify(store.map);
        if (names === lastNames) return;
        lastNames = names;
        for (const room of client.getRooms()) {
            if (DMRoomMap.shared()?.getUserIdForRoomId(room.roomId)) room.recalculate();
        }
    };
    store.on(NICKNAMES_CHANGED, onChange);

    const onAccountData = (event: MatrixEvent): void => {
        if (event.getType() === PSST_PRIVATE_STORE_TYPE) void sync.refresh();
    };
    client.on(ClientEvent.AccountData, onAccountData);

    let started = false;
    const onSync = (): void => {
        if (started || !client.isInitialSyncComplete()) return;
        started = true;
        client.off(ClientEvent.Sync, onSync);
        void sync.attach(new MatrixPrivateStoreBackend(client));
    };
    client.on(ClientEvent.Sync, onSync);
    onSync();

    // Retry (keys arriving on a fresh device, offline edits) every minute.
    const timer = window.setInterval(() => void sync.refresh(), 60_000);

    return () => {
        window.clearInterval(timer);
        client.off(ClientEvent.AccountData, onAccountData);
        client.off(ClientEvent.Sync, onSync);
        store.off(NICKNAMES_CHANGED, onChange);
        store.dmPartnerResolver = null;
        sync.detach();
        store.configure(null);
        if (psstNicknameSync === sync) psstNicknameSync = null;
    };
}
