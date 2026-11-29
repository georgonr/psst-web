/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-19): keeps the custom names in sync with the private encrypted room — a port of iOS
 * `PsstNicknameSync`:
 * - a snapshot from the room is merged entry by entry; when this device knows something the room lacks it publishes
 *   the merged map (publishing never deletes anything, so a partial map is always safe to send);
 * - a room whose messages can't be decrypted yet is retried later, nothing is overwritten meanwhile;
 * - the room is created only on the first edit, after re-reading the account data from the server; if two devices
 *   create one at the same time both keep the oldest (recordWinner);
 * - nothing is ever sent to a room that is not end-to-end encrypted or has another member (backend.state).
 */

import {
    type NicknameMap,
    type PrivateStoreRecord,
    decodeNicknames,
    decodePrivateStoreRecord,
    encodePrivateStoreRecord,
    hasNews,
    mergeMaps,
    nicknameMessageContent,
    recordWinner,
} from "./nicknames";
import { type PsstNicknameStore } from "./nicknameStore";
import { type RawFetch } from "../common/matrixRaw";

export type PrivateRoomState = "usable" | "unknown" | "unusable";
export type SnapshotLoad = { kind: "loaded"; contents: unknown[] } | { kind: "undecryptable" } | { kind: "failed" };

export interface PrivateStoreBackend {
    readonly ownUserId: string;
    fetchPointer(): Promise<RawFetch>;
    localPointer(): Record<string, unknown> | undefined;
    writePointer(content: Record<string, unknown>): Promise<boolean>;
    createPrivateRoom(): Promise<string | null>;
    state(roomId: string): Promise<PrivateRoomState>;
    loadSnapshots(roomId: string): Promise<SnapshotLoad>;
    send(roomId: string, content: Record<string, unknown>): Promise<boolean>;
    /** Delivers new snapshots (event or content objects) sent by the user; returns an unsubscribe function. */
    observe(roomId: string, onSnapshot: (snapshot: unknown) => void): () => void;
    noticeBody(): string;
}

export class PsstNicknameSync {
    private backend: PrivateStoreBackend | null = null;
    private record: PrivateStoreRecord | null = null;
    private unobserve: (() => void) | null = null;
    private observedRoomId: string | null = null;
    private queue: Promise<void> = Promise.resolve();
    private remoteKnown: NicknameMap = {};
    private isPublishQueued = false;

    public constructor(
        public readonly store: PsstNicknameStore,
        private readonly clock: () => number = () => Date.now(),
    ) {}

    public get roomId(): string | null {
        return this.record?.roomId ?? null;
    }

    public attach(backend: PrivateStoreBackend): Promise<void> {
        this.detach();
        this.backend = backend;
        this.store.configure(backend.ownUserId);
        // Hide a known private room right away (synced account data), before the server answered.
        const local = decodePrivateStoreRecord(backend.localPointer());
        if (local) this.store.setRoomId(local.roomId);
        this.store.setStatus(this.store.needsPublish ? "pending" : "idle");
        return this.refresh();
    }

    public detach(): void {
        this.unobserve?.();
        this.unobserve = null;
        this.observedRoomId = null;
        this.backend = null;
        this.record = null;
        this.remoteKnown = {};
    }

    public refresh(): Promise<void> {
        return this.enqueue(() => this.performRefresh());
    }

    /** Sets (name) or restores (null / blank) a custom name. */
    public setNickname(userId: string, name: string | null): Promise<void> {
        this.store.setLocal(userId, name, this.clock());
        this.store.setStatus("pending");
        return this.enqueue(() => this.performPublish(true));
    }

    private enqueue(operation: () => Promise<void>): Promise<void> {
        const next = this.queue.then(operation).catch(() => {
            /* a failed step leaves the status set; the next refresh retries */
        });
        this.queue = next;
        return next;
    }

    private async performRefresh(): Promise<void> {
        if (!this.backend) return;
        if (this.store.status !== "pending") this.store.setStatus("syncing");
        const roomId = await this.resolveRoom(false);
        if (!roomId) {
            if (this.store.needsPublish) this.store.setStatus("pending");
            else if (this.store.status === "syncing") this.store.setStatus("idle");
            return;
        }
        const remote = await this.load(roomId);
        if (this.store.needsPublish || (remote !== null && hasNews(this.store.map, this.remoteKnown))) {
            await this.performPublish(false);
        }
    }

    private async load(roomId: string): Promise<NicknameMap | null> {
        const backend = this.backend;
        if (!backend) return null;
        const result = await backend.loadSnapshots(roomId);
        switch (result.kind) {
            case "loaded": {
                const remote = result.contents
                    .map((c) => decodeNicknames(c, backend.ownUserId))
                    .reduce<NicknameMap>((acc, m) => (m ? mergeMaps(acc, m) : acc), {});
                this.store.merge(remote);
                this.remoteKnown = mergeMaps(this.remoteKnown, remote);
                this.store.setStatus(this.store.needsPublish ? "pending" : "synced");
                return remote;
            }
            case "undecryptable":
                this.store.setStatus("waitingForKeys");
                return null;
            case "failed":
                this.store.setStatus(this.store.needsPublish ? "pending" : "failed");
                return null;
        }
    }

    private async performPublish(create: boolean): Promise<void> {
        const backend = this.backend;
        if (!backend) return;
        const roomId = await this.resolveRoom(create);
        if (!roomId) {
            this.store.setStatus("pending");
            return;
        }
        const map = this.store.map;
        if (await backend.send(roomId, nicknameMessageContent(map, backend.noticeBody()))) {
            this.remoteKnown = mergeMaps(this.remoteKnown, map);
            this.store.setNeedsPublish(false);
            if (this.store.status !== "waitingForKeys") this.store.setStatus("synced");
        } else {
            this.store.setStatus("pending");
        }
    }

    /** Live snapshot from the room (another device edited). */
    private receive(snapshot: unknown): void {
        const backend = this.backend;
        if (!backend) return;
        const remote = decodeNicknames(snapshot, backend.ownUserId);
        if (!remote) return;
        this.store.merge(remote);
        this.remoteKnown = mergeMaps(this.remoteKnown, remote);
        if (["waitingForKeys", "idle", "failed"].includes(this.store.status)) this.store.setStatus("synced");
        if (hasNews(this.store.map, this.remoteKnown) && !this.isPublishQueued) {
            this.isPublishQueued = true;
            void this.enqueue(async () => {
                this.isPublishQueued = false;
                await this.performPublish(false);
            });
        }
    }

    private async resolveRoom(create: boolean): Promise<string | null> {
        const backend = this.backend;
        if (!backend) return null;
        if (this.record && (await backend.state(this.record.roomId)) === "usable") {
            this.startObserving(this.record.roomId);
            return this.record.roomId;
        }

        let serverRecord: PrivateStoreRecord | null = null;
        let serverKnown = true;
        const fetched = await backend.fetchPointer();
        if (fetched.kind === "content") serverRecord = decodePrivateStoreRecord(fetched.content);
        else if (fetched.kind === "failed") {
            serverKnown = false;
            serverRecord = decodePrivateStoreRecord(backend.localPointer());
        }

        if (serverRecord) {
            switch (await backend.state(serverRecord.roomId)) {
                case "usable":
                    this.adopt(serverRecord);
                    return serverRecord.roomId;
                case "unknown":
                    // Not synced here yet (fresh device) — never replace a room we can't see yet.
                    this.store.setRoomId(serverRecord.roomId);
                    return null;
                case "unusable":
                    break; // left / not private any more: a new one may be created
            }
        }
        if (!create || !serverKnown) return null;

        const roomId = await backend.createPrivateRoom();
        if (!roomId) return null;
        const created: PrivateStoreRecord = { roomId, createdTs: this.clock() };

        let win = created;
        const again = await backend.fetchPointer();
        if (again.kind === "content") {
            const other = decodePrivateStoreRecord(again.content);
            if (other && other.roomId !== roomId && (await backend.state(other.roomId)) !== "unusable") {
                win = recordWinner(other, created);
            }
        }
        if (win === created) await backend.writePointer(encodePrivateStoreRecord(created));
        if ((await backend.state(win.roomId)) === "usable") {
            this.adopt(win);
            return win.roomId;
        }
        this.store.setRoomId(win.roomId);
        return null;
    }

    private adopt(record: PrivateStoreRecord): void {
        if (this.record?.roomId !== record.roomId) this.remoteKnown = {};
        this.record = record;
        this.store.setRoomId(record.roomId);
        this.startObserving(record.roomId);
    }

    private startObserving(roomId: string): void {
        if (this.observedRoomId === roomId || !this.backend) return;
        this.unobserve?.();
        this.observedRoomId = roomId;
        this.unobserve = this.backend.observe(roomId, (snapshot) => this.receive(snapshot));
    }
}
