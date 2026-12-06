/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (R-2701): the psst search index survives a reload — persisted in IndexedDB, every row encrypted.
 *
 * - Database `psst-search` with two stores: `meta` (the key) and `records` (the rows).
 * - The key is an AES-GCM 256 CryptoKey generated with WebCrypto as NON-extractable, per account (user ID + device
 *   ID), and stored in IndexedDB as the CryptoKey object itself (structured clone): the key bytes can't be read
 *   out of the browser, not even by psst. The account is stored only as a SHA-256 hash; another account (or a
 *   missing / unusable key) starts a new, empty index.
 * - Each row is one record `{ iv, data }`: a random 12-byte IV and AES-GCM(JSON of the row) with fixed additional
 *   data. The record key is an auto-increment number, so no event ID, room ID, sender or text is
 *   stored in plaintext. The event ID → record key map is kept in memory only.
 * - Updates are queued and written together (one transaction, at most every `flushDelayMs`).
 * - A record that can't be decrypted or parsed is deleted; a database that can't be opened or has the wrong shape
 *   is deleted and created again (the index is then rebuilt from what psst loads, as in 26.12).
 * - On logout `deletePsstSearchDatabase()` deletes the whole database (Lifecycle.clearStorage).
 *
 * The storage layer gets IndexedDB and WebCrypto through `SearchStoreDeps`, so tests use fake-indexeddb.
 */

import { logger } from "matrix-js-sdk/src/logger";

import { type IndexedMessage, type IndexedMessageKind } from "./searchIndex";

export const PSST_SEARCH_DB_NAME = "psst-search";
const DB_VERSION = 1;
const META = "meta";
const RECORDS = "records";
const KEY_ID = "key";
const IV_BYTES = 12;
const AAD = new TextEncoder().encode("eu.macet.psst.search.v1");

const KINDS: ReadonlySet<IndexedMessageKind> = new Set<IndexedMessageKind>([
    "text",
    "notice",
    "emote",
    "image",
    "video",
    "audio",
    "voice",
    "file",
    "location",
    "poll",
    "sticker",
]);

export interface SearchStoreDeps {
    idb: IDBFactory;
    subtle: SubtleCrypto;
    randomBytes: (length: number) => Uint8Array<ArrayBuffer>;
}

interface MetaKey {
    /** SHA-256 (hex) of "userId|deviceId". */
    account: string;
    key: CryptoKey;
}

interface StoredRecord {
    iv: Uint8Array;
    data: ArrayBuffer;
}

/** IndexedDB + WebCrypto of this browser, or null when either is missing (then the index stays in memory). */
export function browserSearchStoreDeps(): SearchStoreDeps | null {
    const idb = globalThis.indexedDB;
    const c = globalThis.crypto;
    if (!idb || !c?.subtle || typeof c.getRandomValues !== "function") return null;
    return {
        idb,
        subtle: c.subtle,
        randomBytes: (length) => c.getRandomValues(new Uint8Array(length)),
    };
}

function request<T>(req: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        req.onsuccess = (): void => resolve(req.result);
        req.onerror = (): void => reject(req.error ?? new Error("IndexedDB request failed"));
    });
}

function done(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = (): void => resolve();
        tx.onerror = (): void => reject(tx.error ?? new Error("IndexedDB transaction failed"));
        tx.onabort = (): void => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
}

function openDatabase(idb: IDBFactory): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = idb.open(PSST_SEARCH_DB_NAME, DB_VERSION);
        req.onupgradeneeded = (): void => {
            const db = req.result;
            if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
            if (!db.objectStoreNames.contains(RECORDS)) db.createObjectStore(RECORDS, { autoIncrement: true });
        };
        req.onsuccess = (): void => resolve(req.result);
        req.onerror = (): void => reject(req.error ?? new Error("IndexedDB open failed"));
        req.onblocked = (): void => logger.warn("PSST (R-2701): search database open is blocked");
    });
}

/** Deletes the persisted search index (logout). Resolves also when there is nothing to delete. */
export function deletePsstSearchDatabase(idb: IDBFactory | undefined = globalThis.indexedDB): Promise<void> {
    if (!idb) return Promise.resolve();
    return new Promise((resolve) => {
        let req: IDBOpenDBRequest;
        try {
            req = idb.deleteDatabase(PSST_SEARCH_DB_NAME);
        } catch (e) {
            logger.warn("PSST (R-2701): deleting the search database failed", e);
            resolve();
            return;
        }
        req.onsuccess = (): void => resolve();
        req.onerror = (): void => {
            logger.warn("PSST (R-2701): deleting the search database failed", req.error);
            resolve();
        };
        // Open connections get `versionchange` and close themselves; the delete then goes through.
        req.onblocked = (): void => logger.info("PSST (R-2701): search database delete waits for open connections");
    });
}

async function sha256Hex(subtle: SubtleCrypto, text: string): Promise<string> {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isUsableKey(key: unknown): key is CryptoKey {
    if (!key || typeof key !== "object") return false;
    const k = key as CryptoKey;
    return (
        k.type === "secret" &&
        k.algorithm?.name === "AES-GCM" &&
        k.extractable === false &&
        Array.isArray(k.usages) &&
        k.usages.includes("encrypt") &&
        k.usages.includes("decrypt")
    );
}

/** The plaintext of one record (only ever held in memory). */
type Row = [eventId: string, roomId: string, senderId: string, ts: number, kind: IndexedMessageKind, body: string];

export function encodeRow(m: IndexedMessage): Uint8Array<ArrayBuffer> {
    const row: Row = [m.eventId, m.roomId, m.senderId, m.ts, m.kind, m.body];
    return new TextEncoder().encode(JSON.stringify(row));
}

/** The row, or null when it isn't a valid index row. */
export function decodeRow(bytes: ArrayBuffer | Uint8Array): IndexedMessage | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return null;
    }
    if (!Array.isArray(parsed) || parsed.length !== 6) return null;
    const [eventId, roomId, senderId, ts, kind, body] = parsed as unknown[];
    if (typeof eventId !== "string" || !eventId) return null;
    if (typeof roomId !== "string" || !roomId) return null;
    if (typeof senderId !== "string" || !senderId) return null;
    if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
    if (typeof kind !== "string" || !KINDS.has(kind as IndexedMessageKind)) return null;
    if (typeof body !== "string") return null;
    return { eventId, roomId, senderId, ts, kind: kind as IndexedMessageKind, body };
}

export interface LoadResult {
    messages: IndexedMessage[];
    /** Records that could not be decrypted / parsed (or duplicates) and were deleted. */
    dropped: number;
}

export class PersistentSearchStore {
    private readonly ids = new Map<string, IDBValidKey>();
    private readonly queue = new Map<string, IndexedMessage | null>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private chain: Promise<void> = Promise.resolve();
    private closed = false;

    private constructor(
        private readonly db: IDBDatabase,
        private readonly key: CryptoKey,
        private readonly deps: SearchStoreDeps,
        private readonly flushDelayMs: number,
    ) {
        // A logout deletes the database: let it through.
        db.onversionchange = (): void => this.close();
    }

    /**
     * Opens (or creates) the encrypted index for an account. Null when this browser has no IndexedDB / WebCrypto
     * or the database can't be used even after deleting it — then psst search stays in memory, as in 26.12.
     */
    public static async open(
        account: string,
        deps: SearchStoreDeps | null = browserSearchStoreDeps(),
        flushDelayMs = 500,
    ): Promise<PersistentSearchStore | null> {
        if (!deps) return null;
        try {
            return await PersistentSearchStore.openOnce(account, deps, flushDelayMs);
        } catch (e) {
            logger.warn("PSST (R-2701): search database unusable, creating it again", e);
        }
        try {
            await deletePsstSearchDatabase(deps.idb);
            return await PersistentSearchStore.openOnce(account, deps, flushDelayMs);
        } catch (e) {
            logger.warn("PSST (R-2701): search database not available, search stays in memory", e);
            return null;
        }
    }

    private static async openOnce(
        account: string,
        deps: SearchStoreDeps,
        flushDelayMs: number,
    ): Promise<PersistentSearchStore> {
        const db = await openDatabase(deps.idb);
        try {
            if (!db.objectStoreNames.contains(META) || !db.objectStoreNames.contains(RECORDS)) {
                throw new Error("search database has the wrong shape");
            }
            const accountHash = await sha256Hex(deps.subtle, account);
            const meta = (await request(db.transaction(META, "readonly").objectStore(META).get(KEY_ID))) as
                | Partial<MetaKey>
                | undefined;
            let key: CryptoKey;
            if (meta && meta.account === accountHash && isUsableKey(meta.key)) {
                key = meta.key;
            } else {
                // First start, another account, or an unusable key: the old rows can't be trusted / read.
                key = await deps.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
                const tx = db.transaction([META, RECORDS], "readwrite");
                tx.objectStore(RECORDS).clear();
                tx.objectStore(META).put({ account: accountHash, key } satisfies MetaKey, KEY_ID);
                await done(tx);
            }
            return new PersistentSearchStore(db, key, deps, flushDelayMs);
        } catch (e) {
            db.close();
            throw e;
        }
    }

    public get isClosed(): boolean {
        return this.closed;
    }

    /** Decrypts every row. Undecryptable / invalid / duplicate records are deleted. */
    public async load(): Promise<LoadResult> {
        const tx = this.db.transaction(RECORDS, "readonly");
        const store = tx.objectStore(RECORDS);
        const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll())]);
        const bad: IDBValidKey[] = [];
        const byEvent = new Map<string, { key: IDBValidKey; message: IndexedMessage }>();
        for (let i = 0; i < keys.length; i++) {
            const message = await this.decrypt(values[i]);
            if (!message) {
                bad.push(keys[i]);
                continue;
            }
            const previous = byEvent.get(message.eventId);
            if (previous) bad.push(previous.key); // keep the newer record
            byEvent.set(message.eventId, { key: keys[i], message });
        }
        if (bad.length > 0 && !this.closed) {
            const del = this.db.transaction(RECORDS, "readwrite");
            for (const key of bad) del.objectStore(RECORDS).delete(key);
            await done(del);
            logger.warn(`PSST (R-2701): dropped ${bad.length} unreadable search records`);
        }
        const messages: IndexedMessage[] = [];
        for (const [eventId, { key, message }] of byEvent) {
            this.ids.set(eventId, key);
            messages.push(message);
        }
        return { messages, dropped: bad.length };
    }

    public put(message: IndexedMessage): void {
        this.enqueue(message.eventId, message);
    }

    public remove(eventId: string): void {
        if (!this.ids.has(eventId) && !this.queue.has(eventId)) return;
        this.enqueue(eventId, null);
    }

    /** Writes everything queued so far. */
    public flush(): Promise<void> {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.chain = this.chain.then(() => this.write()).catch((e) => logger.warn("PSST (R-2701): search write", e));
        return this.chain;
    }

    /** Stops writing and closes the database (anything not flushed is dropped). */
    public close(): void {
        if (this.closed) return;
        this.closed = true;
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.queue.clear();
        this.db.close();
    }

    private enqueue(eventId: string, message: IndexedMessage | null): void {
        if (this.closed) return;
        this.queue.set(eventId, message);
        if (this.timer === null) this.timer = setTimeout(() => void this.flush(), this.flushDelayMs);
    }

    private async write(): Promise<void> {
        if (this.closed || this.queue.size === 0) return;
        const batch = [...this.queue];
        this.queue.clear();
        // Encrypt first: a transaction must not wait for anything but IndexedDB.
        const encrypted: Array<[string, StoredRecord | null]> = [];
        for (const [eventId, message] of batch) {
            encrypted.push([eventId, message ? await this.encrypt(message) : null]);
        }
        if (this.closed) return;
        const tx = this.db.transaction(RECORDS, "readwrite");
        const store = tx.objectStore(RECORDS);
        for (const [eventId, record] of encrypted) {
            const existing = this.ids.get(eventId);
            if (!record) {
                if (existing !== undefined) store.delete(existing);
                this.ids.delete(eventId);
                continue;
            }
            const req = existing !== undefined ? store.put(record, existing) : store.add(record);
            req.onsuccess = (): void => {
                this.ids.set(eventId, req.result);
            };
        }
        await done(tx);
    }

    private async encrypt(message: IndexedMessage): Promise<StoredRecord> {
        const iv = this.deps.randomBytes(IV_BYTES);
        const data = await this.deps.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: AAD },
            this.key,
            encodeRow(message),
        );
        return { iv, data };
    }

    private async decrypt(value: unknown): Promise<IndexedMessage | null> {
        if (!value || typeof value !== "object") return null;
        const { iv, data } = value as Partial<StoredRecord>;
        if (!(iv instanceof Uint8Array) || iv.length !== IV_BYTES || !(data instanceof ArrayBuffer)) return null;
        try {
            const plain = await this.deps.subtle.decrypt(
                { name: "AES-GCM", iv: new Uint8Array(iv), additionalData: AAD },
                this.key,
                data,
            );
            return decodeRow(plain);
        } catch {
            return null;
        }
    }
}
