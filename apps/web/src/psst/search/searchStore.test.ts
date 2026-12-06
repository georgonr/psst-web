/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

// @vitest-environment node

/* PSST (R-2701): the encrypted, persisted psst search index. */

import { describe, it, expect, beforeEach } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { webcrypto } from "node:crypto";

import {
    PSST_SEARCH_DB_NAME,
    PersistentSearchStore,
    type SearchStoreDeps,
    decodeRow,
    deletePsstSearchDatabase,
    encodeRow,
} from "./searchStore";
import { type IndexedMessage, MessageSearchIndex } from "./searchIndex";

const ACCOUNT = "@alice:psst.pro|DEVICEA";

const msg = (eventId: string, body: string, extra: Partial<IndexedMessage> = {}): IndexedMessage => ({
    eventId,
    roomId: "!room:psst.pro",
    senderId: "@bob:psst.pro",
    ts: 1_764_000_000_000,
    kind: "text",
    body,
    ...extra,
});

function rawRecords(idb: IDBFactory, store: string): Promise<Array<{ key: IDBValidKey; value: unknown }>> {
    return new Promise((resolve, reject) => {
        const open = idb.open(PSST_SEARCH_DB_NAME);
        open.onerror = (): void => reject(open.error);
        open.onsuccess = (): void => {
            const db = open.result;
            const tx = db.transaction(store, "readonly");
            const out: Array<{ key: IDBValidKey; value: unknown }> = [];
            const cursor = tx.objectStore(store).openCursor();
            cursor.onsuccess = (): void => {
                const c = cursor.result;
                if (c) {
                    out.push({ key: c.key, value: c.value });
                    c.continue();
                } else {
                    db.close();
                    resolve(out);
                }
            };
            cursor.onerror = (): void => reject(cursor.error);
        };
    });
}

function mutateRecords(idb: IDBFactory, fn: (store: IDBObjectStore) => void): Promise<void> {
    return new Promise((resolve, reject) => {
        const open = idb.open(PSST_SEARCH_DB_NAME);
        open.onerror = (): void => reject(open.error);
        open.onsuccess = (): void => {
            const db = open.result;
            const tx = db.transaction("records", "readwrite");
            fn(tx.objectStore("records"));
            tx.oncomplete = (): void => {
                db.close();
                resolve();
            };
            tx.onerror = (): void => reject(tx.error);
        };
    });
}

describe("PSST (R-2701) persisted search index", () => {
    let deps: SearchStoreDeps;

    beforeEach(() => {
        deps = {
            idb: new IDBFactory(),
            subtle: webcrypto.subtle as unknown as SubtleCrypto,
            randomBytes: (n) => webcrypto.getRandomValues(new Uint8Array(n)),
        };
    });

    it("row codec round-trips and rejects anything else", () => {
        const m = msg("$e1", "Čakám na Ľuboša https://psst.pro", { kind: "file" });
        expect(new TextDecoder().decode(encodeRow(m))).toBe(
            '["$e1","!room:psst.pro","@bob:psst.pro",1764000000000,"file","Čakám na Ľuboša https://psst.pro"]',
        );
        expect(decodeRow(encodeRow(m))).toEqual(m);
        const bad = (s: string): IndexedMessage | null => decodeRow(new TextEncoder().encode(s));
        expect(bad("not json")).toBeNull();
        expect(bad("{}")).toBeNull();
        expect(bad('["$e","!r","@s",1,"text"]')).toBeNull();
        expect(bad('["$e","!r","@s",1,"bogus","x"]')).toBeNull();
        expect(bad('["","!r","@s",1,"text","x"]')).toBeNull();
        expect(bad('["$e","!r","@s","1","text","x"]')).toBeNull();
    });

    it("survives a reload: rows written in one session are loaded in the next", async () => {
        const a = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        expect(await a.load()).toEqual({ messages: [], dropped: 0 });
        a.put(msg("$e1", "ahoj svet"));
        a.put(msg("$e2", "druhá správa"));
        a.put(msg("$e3", "zmažem"));
        await a.flush();
        a.put(msg("$e2", "druhá správa (upravená)"));
        a.remove("$e3");
        await a.flush();
        a.close();

        const b = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        const { messages, dropped } = await b.load();
        expect(dropped).toBe(0);
        expect(messages.map((m) => [m.eventId, m.body]).sort()).toEqual([
            ["$e1", "ahoj svet"],
            ["$e2", "druhá správa (upravená)"],
        ]);
        // An edit replaced the record instead of adding a second one.
        expect(await rawRecords(deps.idb, "records")).toHaveLength(2);
        b.close();
    });

    it("stores no plaintext: AES-GCM records with a fresh 12-byte IV and a non-extractable CryptoKey", async () => {
        const s = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        await s.load();
        s.put(msg("$secret-event", "tajné heslo 1234"));
        s.put(msg("$secret-event-2", "tajné heslo 1234"));
        await s.flush();
        s.close();

        const records = await rawRecords(deps.idb, "records");
        expect(records).toHaveLength(2);
        const ivs = new Set<string>();
        for (const { key, value } of records) {
            expect(typeof key).toBe("number"); // no event ID as the key
            const { iv, data } = value as { iv: Uint8Array; data: ArrayBuffer };
            expect(iv).toBeInstanceOf(Uint8Array);
            expect(iv.length).toBe(12);
            ivs.add(Buffer.from(iv).toString("hex"));
            const bytes = Buffer.from(data).toString("latin1");
            for (const plain of ["tajn", "heslo", "1234", "$secret", "!room", "@bob", "psst.pro"])
                expect(bytes).not.toContain(plain);
        }
        expect(ivs.size).toBe(2); // same text, different IVs

        const meta = await rawRecords(deps.idb, "meta");
        expect(meta).toHaveLength(1);
        const { account, key } = meta[0].value as { account: string; key: CryptoKey };
        expect(account).toMatch(/^[0-9a-f]{64}$/); // only a hash of the account
        expect(JSON.stringify(meta[0].value)).not.toContain("alice");
        expect(key.extractable).toBe(false);
        expect(key.algorithm).toEqual({ name: "AES-GCM", length: 256 });
        await expect(webcrypto.subtle.exportKey("raw", key as webcrypto.CryptoKey)).rejects.toThrow();
    });

    it("another account (or device) starts an empty index with a new key", async () => {
        const a = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        await a.load();
        a.put(msg("$e1", "alice"));
        await a.flush();
        a.close();

        const b = (await PersistentSearchStore.open("@alice:psst.pro|DEVICEB", deps, 10))!;
        expect((await b.load()).messages).toEqual([]);
        expect(await rawRecords(deps.idb, "records")).toHaveLength(0);
        b.close();
    });

    it("drops corrupt records and keeps the rest", async () => {
        const a = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        await a.load();
        a.put(msg("$good", "dobrý"));
        a.put(msg("$flip", "pokazím"));
        await a.flush();
        a.close();

        const records = await rawRecords(deps.idb, "records");
        await mutateRecords(deps.idb, (store) => {
            // a flipped ciphertext byte (GCM tag fails), garbage and a wrong IV length
            const victim = records[1];
            const { iv, data } = victim.value as { iv: Uint8Array; data: ArrayBuffer };
            const flipped = new Uint8Array(data.slice(0));
            flipped[0] ^= 0xff;
            store.put({ iv, data: flipped.buffer }, victim.key);
            store.add("garbage");
            store.add({ iv: new Uint8Array(4), data: new ArrayBuffer(8) });
        });

        const b = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        const { messages, dropped } = await b.load();
        expect(messages.map((m) => m.eventId)).toEqual(["$good"]);
        expect(dropped).toBe(3);
        expect(await rawRecords(deps.idb, "records")).toHaveLength(1);
        b.close();
    });

    it("an unusable key (e.g. lost) starts again instead of failing", async () => {
        const a = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        await a.load();
        a.put(msg("$e1", "x"));
        await a.flush();
        a.close();
        await new Promise<void>((resolve, reject) => {
            const open = deps.idb.open(PSST_SEARCH_DB_NAME);
            open.onsuccess = (): void => {
                const tx = open.result.transaction("meta", "readwrite");
                tx.objectStore("meta").put({ account: "x", key: "not a key" }, "key");
                tx.oncomplete = (): void => {
                    open.result.close();
                    resolve();
                };
            };
            open.onerror = (): void => reject(open.error);
        });
        const b = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        expect((await b.load()).messages).toEqual([]);
        b.close();
    });

    it("a database with the wrong shape is deleted and created again", async () => {
        await new Promise<void>((resolve) => {
            const open = deps.idb.open(PSST_SEARCH_DB_NAME, 1);
            open.onupgradeneeded = (): void => {
                open.result.createObjectStore("something-else");
            };
            open.onsuccess = (): void => {
                open.result.close();
                resolve();
            };
        });
        const s = await PersistentSearchStore.open(ACCOUNT, deps, 10);
        expect(s).not.toBeNull();
        expect((await s!.load()).messages).toEqual([]);
        s!.put(msg("$e1", "funguje"));
        await s!.flush();
        s!.close();
        const again = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        expect((await again.load()).messages.map((m) => m.body)).toEqual(["funguje"]);
        again.close();
    });

    it("without IndexedDB / WebCrypto the index stays in memory", async () => {
        expect(await PersistentSearchStore.open(ACCOUNT, null)).toBeNull();
        const broken: SearchStoreDeps = {
            ...deps,
            idb: {
                open: () => {
                    throw new Error("SecurityError");
                },
                deleteDatabase: () => {
                    throw new Error("SecurityError");
                },
            } as unknown as IDBFactory,
        };
        expect(await PersistentSearchStore.open(ACCOUNT, broken)).toBeNull();
    });

    it("logout deletes the database even while a session has it open", async () => {
        const s = (await PersistentSearchStore.open(ACCOUNT, deps, 10))!;
        await s.load();
        s.put(msg("$e1", "preč"));
        await s.flush();
        await deletePsstSearchDatabase(deps.idb); // the open connection closes itself on versionchange
        expect(s.isClosed).toBe(true);
        s.put(msg("$e2", "po odhlásení")); // ignored
        await s.flush();
        const dbs = await deps.idb.databases();
        expect(dbs.map((d) => d.name)).not.toContain(PSST_SEARCH_DB_NAME);
    });

    it("the index reports only real changes to its observer", () => {
        const index = new MessageSearchIndex();
        const log: string[] = [];
        index.setObserver({ onUpsert: (m) => log.push(`+${m.eventId}`), onRemove: (id) => log.push(`-${id}`) });
        index.upsert(msg("$a", "one"));
        index.upsert(msg("$a", "one")); // unchanged: nothing to write
        index.upsert(msg("$a", "one (edited)"));
        index.restore(msg("$b", "loaded"));
        index.remove("$missing");
        index.upsert(msg("$c", "old", { ts: 1 }));
        index.removeRoom("!room:psst.pro", 10);
        index.wipe();
        expect(log).toEqual(["+$a", "+$a", "+$c", "-$c"]);
    });
});
