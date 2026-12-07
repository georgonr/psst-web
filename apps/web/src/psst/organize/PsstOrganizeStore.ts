/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2612, L2-10, L2-11): folders and the Saved room for the room list.
 *
 * - Folders: account data `eu.macet.psst.folders` (read on start and on every account data sync, written with
 *   optimistic update + revert). The selected folder tab is remembered on this device only.
 * - Saved: account data `eu.macet.psst.saved_messages`; the room is created only on an explicit user action and the
 *   "two devices created one" race is resolved like on iOS (oldest wins). The saved room is pinned at the top.
 * The room list store (RoomListStoreV3) asks {@link PsstOrganizeStore.applyToSections} for every list it builds and
 * re-queries when this store emits {@link PSST_ORGANIZE_UPDATE}.
 */

import {
    ClientEvent,
    type MatrixClient,
    type MatrixEvent,
    type Room,
    TypedEventEmitter,
} from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import DMRoomMap from "../../utils/DMRoomMap";
import { _t } from "../../languageHandler";
import { RoomNotificationStateStore } from "../../stores/notifications/RoomNotificationStateStore";
import { PSST_CHANNEL_EVENT_TYPE, parseChannelState } from "../rooms/channels";
import {
    decodeFolderSet,
    encodeFolderSet,
    folderContains,
    isFolderSetReadOnly,
    PSST_FOLDERS_EVENT_TYPE,
    PSST_FOLDERS_VERSION,
    type PsstChatInfo,
    type PsstChatKind,
    type PsstFolder,
    type PsstFolderSet,
} from "./folders";
import {
    decodeSavedRecord,
    encodeSavedRecord,
    PSST_SAVED_MESSAGES_EVENT_TYPE,
    type PsstSavedRecord,
    type PsstSavedResolution,
    resolveSavedRoom,
    savedRoomCreateOptions,
} from "./saved";
import { isPsstPttRoom } from "../ptt/pttRoomType";

export const PSST_ORGANIZE_UPDATE = "psst_organize_update" as const;

const SELECTED_FOLDER_KEY = "psst_selected_folder";
const CREATED_HERE_KEY = "psst_saved_created_here";
const COMMUNITIES_TAB_KEY = "psst_communities_tab";

function storageGet(key: string): string | null {
    try {
        return window.localStorage.getItem(key);
    } catch {
        return null;
    }
}

function storageSet(key: string, value: string | null): void {
    try {
        if (value === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, value);
    } catch {
        // private mode / blocked storage: only this device's convenience is lost
    }
}

/** Whether the room is a psst channel (has a valid `eu.macet.psst.channel` state). */
export function isChannelRoom(room: Room): boolean {
    return parseChannelState(room.currentState.getStateEvents(PSST_CHANNEL_EVENT_TYPE, "")?.getContent()) !== null;
}

type OrganizeEvents = typeof PSST_ORGANIZE_UPDATE;
type OrganizeHandlers = { [PSST_ORGANIZE_UPDATE]: () => void };

export class PsstOrganizeStore extends TypedEventEmitter<OrganizeEvents, OrganizeHandlers> {
    private static internalInstance: PsstOrganizeStore | undefined;

    public static get instance(): PsstOrganizeStore {
        if (!PsstOrganizeStore.internalInstance) PsstOrganizeStore.internalInstance = new PsstOrganizeStore();
        return PsstOrganizeStore.internalInstance;
    }

    private client: MatrixClient | null = null;
    private folderSetValue: PsstFolderSet = { version: PSST_FOLDERS_VERSION, folders: [] };
    private selectedId: string | null = storageGet(SELECTED_FOLDER_KEY);
    // PSST (R-2701): the "Komunity / Communities" tab shows the joined communities instead of the chats
    private communitiesTab = storageGet(COMMUNITIES_TAB_KEY) === "1";
    private savedRecord: PsstSavedRecord | null = null;
    private pendingFolderWrites = 0;
    private resolving: Promise<string | null> | null = null;

    public get matrixClient(): MatrixClient | null {
        return this.client;
    }

    public start(client: MatrixClient): void {
        if (this.client === client) return;
        this.stop();
        this.client = client;
        client.on(ClientEvent.AccountData, this.onAccountData);
        this.readFolders();
        this.readSaved();
        this.emitUpdate();
    }

    public stop(): void {
        this.client?.removeListener(ClientEvent.AccountData, this.onAccountData);
        this.client = null;
        this.savedRecord = null;
        this.folderSetValue = { version: PSST_FOLDERS_VERSION, folders: [] };
    }

    private emitUpdate(): void {
        this.emit(PSST_ORGANIZE_UPDATE);
    }

    private readonly onAccountData = (event: MatrixEvent): void => {
        if (event.getType() === PSST_FOLDERS_EVENT_TYPE) {
            if (this.readFolders()) this.emitUpdate();
        } else if (event.getType() === PSST_SAVED_MESSAGES_EVENT_TYPE) {
            this.readSaved();
            this.emitUpdate();
        }
    };

    private accountData(type: string): unknown {
        return this.client?.getAccountData(type as never)?.getContent();
    }

    /** Returns whether the folders changed. */
    private readFolders(): boolean {
        // Ignored while a local change is being written, so the echo of an older state can't flash back.
        if (this.pendingFolderWrites > 0) return false;
        const decoded = decodeFolderSet(this.accountData(PSST_FOLDERS_EVENT_TYPE)) ?? {
            version: PSST_FOLDERS_VERSION,
            folders: [],
        };
        if (JSON.stringify(decoded) === JSON.stringify(this.folderSetValue)) return false;
        this.folderSetValue = decoded;
        if (this.selectedId && !decoded.folders.some((f) => f.id === this.selectedId)) this.setSelected(null);
        return true;
    }

    // ----- Folders -----

    public get folderSet(): PsstFolderSet {
        return this.folderSetValue;
    }

    public get folders(): PsstFolder[] {
        return this.folderSetValue.folders;
    }

    public get isReadOnly(): boolean {
        return isFolderSetReadOnly(this.folderSetValue);
    }

    public get selectedFolderId(): string | null {
        return this.selectedId && this.folders.some((f) => f.id === this.selectedId) ? this.selectedId : null;
    }

    public get selectedFolder(): PsstFolder | undefined {
        const id = this.selectedFolderId;
        return id ? this.folders.find((f) => f.id === id) : undefined;
    }

    public selectFolder(id: string | null): void {
        if (id === this.selectedFolderId && !this.communitiesTab) return;
        this.setCommunitiesTab(false);
        this.setSelected(id);
        this.emitUpdate();
    }

    /** PSST (R-2701): whether the "Komunity / Communities" tab is selected. */
    public get communitiesSelected(): boolean {
        return this.communitiesTab;
    }

    /** PSST (R-2701): selects the "Komunity / Communities" tab. */
    public selectCommunities(): void {
        if (this.communitiesTab) return;
        this.setCommunitiesTab(true);
        this.emitUpdate();
    }

    private setCommunitiesTab(on: boolean): void {
        this.communitiesTab = on;
        storageSet(COMMUNITIES_TAB_KEY, on ? "1" : null);
    }

    private setSelected(id: string | null): void {
        this.selectedId = id;
        storageSet(SELECTED_FOLDER_KEY, id);
    }

    /** Writes the folders (optimistically). Resolves false (and reverts) when the write failed. */
    public async saveFolderSet(set: PsstFolderSet): Promise<boolean> {
        const client = this.client;
        if (!client || this.isReadOnly) return false;
        const previous = this.folderSetValue;
        this.folderSetValue = set;
        if (this.selectedId && !set.folders.some((f) => f.id === this.selectedId)) this.setSelected(null);
        this.emitUpdate();
        this.pendingFolderWrites++;
        try {
            await client.setAccountData(PSST_FOLDERS_EVENT_TYPE as never, encodeFolderSet(set) as never);
            return true;
        } catch (e) {
            logger.warn("psst: saving folders failed", e);
            this.folderSetValue = previous;
            this.emitUpdate();
            return false;
        } finally {
            this.pendingFolderWrites--;
        }
    }

    // ----- Chats -----

    public chatKind(room: Room): PsstChatKind {
        if (this.savedRecord && room.roomId === this.savedRecord.roomId) return "saved";
        let dmMap: DMRoomMap | undefined;
        try {
            dmMap = DMRoomMap.shared();
        } catch {
            dmMap = undefined;
        }
        if (dmMap?.getUserIdForRoomId(room.roomId)) return "direct";
        return isChannelRoom(room) ? "channel" : "group";
    }

    public chatInfo(room: Room): PsstChatInfo {
        const state = RoomNotificationStateStore.instance.getRoomState(room);
        return {
            id: room.roomId,
            kind: this.chatKind(room),
            isUnread: state.isUnread,
            isMuted: state.muted,
            isJoined: room.getMyMembership() === KnownMembership.Join,
        };
    }

    private joinedRooms(): Room[] {
        return (this.client?.getVisibleRooms() ?? []).filter(
            (r) => r.getMyMembership() === KnownMembership.Join && !r.isSpaceRoom() && !isPsstPttRoom(r),
        );
    }

    public chatCount(folder: PsstFolder): number {
        return this.joinedRooms().filter((r) => folderContains(folder, this.chatInfo(r))).length;
    }

    public unreadCount(folder: PsstFolder): number {
        return this.joinedRooms().filter((r) => {
            const info = this.chatInfo(r);
            return info.isUnread && folderContains(folder, info);
        }).length;
    }

    /**
     * The room list with the selected folder applied and the Saved room pinned at the top.
     * @param activeRoomId the open room — kept in the list so that it doesn't vanish when it becomes read.
     */
    public applyToSections<S extends { rooms: Room[] }>(sections: S[], activeRoomId?: string | null): S[] {
        const folder = this.selectedFolder;
        const savedId = this.savedRecord?.roomId;
        if (!folder && !savedId) return sections;
        return sections.map((section) => {
            let rooms = section.rooms;
            if (folder) {
                rooms = rooms.filter((r) => r.roomId === activeRoomId || folderContains(folder, this.chatInfo(r)));
            }
            if (savedId) {
                const index = rooms.findIndex((r) => r.roomId === savedId);
                if (index > 0) rooms = [rooms[index], ...rooms.slice(0, index), ...rooms.slice(index + 1)];
            }
            return rooms === section.rooms ? section : { ...section, rooms };
        });
    }

    // ----- Saved -----

    private readSaved(): void {
        const server = decodeSavedRecord(this.accountData(PSST_SAVED_MESSAGES_EVENT_TYPE));
        // Only a room this device created and is still in may compete (a left room must never win back).
        const mine = this.createdHere;
        const usableMine = mine && this.isJoined(mine.roomId) ? mine : null;
        if (this.resolving) {
            this.savedRecord = server ?? this.savedRecord;
            return;
        }
        void this.apply(resolveSavedRoom(server, usableMine));
    }

    public get savedRoomId(): string | null {
        return this.savedRecord?.roomId ?? null;
    }

    private get createdHereKey(): string {
        return `${CREATED_HERE_KEY}.${this.client?.getUserId() ?? ""}`;
    }

    private get createdHere(): PsstSavedRecord | null {
        const raw = storageGet(this.createdHereKey);
        if (!raw) return null;
        try {
            return decodeSavedRecord(JSON.parse(raw));
        } catch {
            return null;
        }
    }

    private set createdHere(record: PsstSavedRecord | null) {
        storageSet(this.createdHereKey, record ? JSON.stringify(encodeSavedRecord(record)) : null);
    }

    private isJoined(roomId: string): boolean {
        return this.client?.getRoom(roomId)?.getMyMembership() === KnownMembership.Join;
    }

    private async apply(resolution: PsstSavedResolution): Promise<void> {
        if (resolution.kind === "use_and_write" && this.client) {
            try {
                await this.client.setAccountData(
                    PSST_SAVED_MESSAGES_EVENT_TYPE as never,
                    encodeSavedRecord(resolution.record) as never,
                );
            } catch (e) {
                logger.warn("psst: writing the saved messages record failed", e);
            }
        }
        const roomId = resolution.kind === "create" ? null : resolution.record.roomId;
        if (roomId !== (this.savedRecord?.roomId ?? null)) {
            this.savedRecord = resolution.kind === "create" ? null : resolution.record;
            this.emitUpdate();
        }
    }

    /**
     * The saved room's ID: from the server's account data, or — when `create` is true and there is none (or the user
     * has left it) — a newly created encrypted room. Re-checks the server after creating so that a room created by
     * another device at the same time is detected.
     */
    public resolveSavedRoom(create: boolean): Promise<string | null> {
        if (this.resolving) return this.resolving;
        this.resolving = this.performResolve(create).finally(() => {
            this.resolving = null;
        });
        return this.resolving;
    }

    private async fetchServerRecord(): Promise<PsstSavedRecord | null> {
        const client = this.client;
        if (!client) return null;
        try {
            const content = await client.getAccountDataFromServer(PSST_SAVED_MESSAGES_EVENT_TYPE as never);
            return decodeSavedRecord(content);
        } catch {
            return decodeSavedRecord(this.accountData(PSST_SAVED_MESSAGES_EVENT_TYPE));
        }
    }

    private async performResolve(create: boolean): Promise<string | null> {
        const client = this.client;
        if (!client) return null;
        let server = await this.fetchServerRecord();
        // A recorded room the user is no longer in can't be used (a private room without members is dead).
        if (server && !this.isJoined(server.roomId)) server = null;
        let mine = this.createdHere;
        if (mine && !this.isJoined(mine.roomId)) {
            mine = null;
            this.createdHere = null;
        }
        const resolution = resolveSavedRoom(server, mine);
        if (resolution.kind !== "create") {
            await this.apply(resolution);
            return this.savedRoomId;
        }
        if (!create) return null;

        const { room_id: roomId } = await client.createRoom(
            savedRoomCreateOptions({
                name: _t("psst_organize|saved_room_name"),
                topic: _t("psst_organize|saved_room_topic"),
            }),
        );
        const record: PsstSavedRecord = { roomId, createdTs: Date.now(), version: 1 };
        this.createdHere = record;
        // Race check: another device may have written its room in the meantime.
        const latest = await this.fetchServerRecord();
        await this.apply(resolveSavedRoom(latest, record));
        return this.savedRoomId;
    }
}
