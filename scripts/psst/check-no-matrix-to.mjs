#!/usr/bin/env node
/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/**
 * PSST (D111) gate: psst must never create or show a matrix.to link. Fails when "matrix.to" appears
 *  - in the sources (apps/web/src, apps/web/res, apps/web/psst, apps/desktop/src, packages/<pkg>/src) outside
 *    scripts/psst/matrix-to-allowlist.json (each entry with a reason and a maximum count) and the test rules;
 *  - with --bundle <dir> (a built webapp, e.g. apps/web/webapp): in any shipped .js/.html/.json/.css/.txt file
 *    (source maps are skipped), unless the surrounding code matches one of the allowlisted bundle patterns
 *    (parsers / input checks). Best effort: minifiers may reshape code, then the pattern needs updating.
 *
 * Usage:  node scripts/psst/check-no-matrix-to.mjs [--bundle apps/web/webapp]
 */

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { join, relative, resolve, dirname } = path;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const NEEDLE = /matrix\.to(?![A-Za-z0-9_])/gi;
const allowlist = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "matrix-to-allowlist.json"), "utf8"),
);

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|json|html?|css|pcss|md|txt|svg)$/i;
const SKIP_DIRS = new Set(["node_modules", "lib", "dist", "build", "webapp", ".git", "coverage"]);

function walk(dir, out = []) {
    if (!existsSync(dir)) return out;
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
            if (!SKIP_DIRS.has(name)) walk(full, out);
        } else if (st.isFile()) {
            out.push(full);
        }
    }
    return out;
}

function sourceRoots() {
    const roots = ["apps/web/src", "apps/web/res", "apps/web/psst", "apps/desktop/src"];
    const pkgDir = join(ROOT, "packages");
    if (existsSync(pkgDir)) {
        for (const pkg of readdirSync(pkgDir)) {
            if (existsSync(join(pkgDir, pkg, "src"))) roots.push(`packages/${pkg}/src`);
        }
    }
    return roots;
}

function checkSources() {
    const failures = [];
    const entries = new Map(allowlist.sources.map((e) => [e.path, e]));
    const rules = allowlist.sourceRules.map((r) => new RegExp(r.pattern));
    const seen = new Map();
    let files = 0;
    for (const root of sourceRoots()) {
        for (const file of walk(join(ROOT, root))) {
            if (!SOURCE_EXT.test(file)) continue;
            files++;
            const rel = relative(ROOT, file).split("\\").join("/");
            const lines = readFileSync(file, "utf8").split("\n");
            const hits = [];
            lines.forEach((line, i) => {
                if (line.match(NEEDLE)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 160)}`);
            });
            if (hits.length === 0) continue;
            if (rules.some((r) => r.test(rel))) continue;
            const entry = entries.get(rel);
            if (!entry) {
                failures.push(...hits.map((h) => `not allowlisted: ${h}`));
                continue;
            }
            const count = hits.reduce((n, h) => n + (h.match(NEEDLE)?.length ?? 0), 0);
            seen.set(rel, count);
            if (count > entry.max) {
                failures.push(`${rel}: ${count} occurrences, allowlist permits ${entry.max} (${entry.reason})`);
                failures.push(...hits.map((h) => `    ${h}`));
            }
        }
    }
    for (const e of allowlist.sources) {
        if (!seen.has(e.path)) console.warn(`note: allowlist entry no longer needed: ${e.path}`);
    }
    return { failures, files };
}

function checkBundle(dir) {
    const failures = [];
    const patterns = allowlist.bundle.map((b) => ({ re: new RegExp(b.pattern), reason: b.reason, used: 0 }));
    const base = resolve(dir);
    if (!existsSync(base)) {
        return { failures: [`bundle dir not found: ${dir}`], files: 0, patterns };
    }
    let files = 0;
    const walkAll = (d, out = []) => {
        for (const name of readdirSync(d)) {
            const full = join(d, name);
            const st = statSync(full);
            if (st.isDirectory()) walkAll(full, out);
            else out.push(full);
        }
        return out;
    };
    for (const file of walkAll(base)) {
        if (!/\.(?:[cm]?js|html?|json|css|txt|svg)$/i.test(file) || file.endsWith(".map")) continue;
        files++;
        const text = readFileSync(file, "utf8");
        for (const m of text.matchAll(NEEDLE)) {
            const ctx = text.slice(Math.max(0, m.index - 120), m.index + 120);
            const hit = patterns.find((p) => p.re.test(ctx));
            if (hit) {
                hit.used++;
                continue;
            }
            failures.push(`${relative(base, file)} @${m.index}: …${ctx.replace(/\s+/g, " ")}…`);
        }
    }
    return { failures, files, patterns };
}

const args = process.argv.slice(2);
let failed = false;

const src = checkSources();
if (src.failures.length) {
    failed = true;
    console.error(`matrix.to found in sources outside the allowlist (scripts/psst/matrix-to-allowlist.json):`);
    for (const f of src.failures) console.error(`  ${f}`);
} else {
    console.log(`sources OK: ${src.files} files checked, matrix.to only in allowlisted places`);
}

const bundleIdx = args.indexOf("--bundle");
if (bundleIdx >= 0) {
    const dir = args[bundleIdx + 1];
    if (!dir) {
        console.error("--bundle needs a directory");
        process.exit(2);
    }
    const b = checkBundle(dir);
    if (b.failures.length) {
        failed = true;
        console.error(`matrix.to found in the built bundle (${dir}) outside the allowlisted patterns:`);
        for (const f of b.failures) console.error(`  ${f}`);
    } else {
        console.log(`bundle OK: ${b.files} files checked in ${dir}`);
    }
    for (const p of b.patterns) console.log(`  allowlisted bundle pattern used ${p.used}x: ${p.reason}`);
}

process.exit(failed ? 1 : 0);
