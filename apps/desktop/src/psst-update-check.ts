/*
 * PSST: "new version available" check against https://app.psst.pro/download (DECISIONS D59).
 *
 * Element's auto-updater needs Squirrel (not MSI) on Windows and a signed app on macOS, and points at Element's
 * servers — psst does not use it. Instead, shortly after start and then once a day, the app reads the public
 * latest.json of the download page and, if a newer build than the installed one exists for this platform,
 * shows a system notification.
 *
 * PSST (R-2701-UX): Windows auto-update. Since 27.01 the Windows app is a per-user NSIS install (no admin rights,
 * never a reboot). When the app was installed that way, clicking the notification downloads the installer listed
 * in latest.json, checks its SHA-256 against latest.json and runs it as `/S --updated --force-run` (the same
 * command electron-updater's NsisUpdater uses): psst quits, the installer replaces the files and starts psst
 * again. Any other case (macOS, the old MSI / Squirrel installs, a download or checksum error) opens the page.
 */
import { app, Notification, net, shell } from "electron";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const PAGE = "https://app.psst.pro/download/";
const LATEST = PAGE + "latest.json";

export interface LatestEntry {
    build: number;
    file: string;
    sha256?: string;
}

function installedBuild(): number {
    try {
        const pkg = createRequire(import.meta.url)("../package.json") as { psstBuild?: number | string };
        return Number(pkg.psstBuild ?? 0) || 0;
    } catch {
        return 0;
    }
}

function platformKey(): string | null {
    if (process.platform === "win32") return "windows";
    if (process.platform === "darwin") return "macos";
    return null;
}

/**
 * PSST (R-2701-UX): the latest.json entry is a per-user installer this app can run itself — a D54 file name
 * `psst-windows-<YYYYMMDD>-b<N>-setup.exe` of a newer build with a SHA-256. Old pages list an MSI: never run it.
 */
export function windowsInstallerOf(entry: LatestEntry | undefined, mine: number): LatestEntry | null {
    if (!entry || !(entry.build > mine)) return null;
    const m = /^psst-windows-\d{8}-b(\d+)-setup\.exe$/.exec(entry.file ?? "");
    if (!m || Number(m[1]) !== entry.build) return null;
    if (!/^[0-9a-f]{64}$/.test(entry.sha256 ?? "")) return null;
    return entry;
}

/** PSST (R-2701-UX): installed by the per-user NSIS installer (it puts its uninstaller next to psst.exe). */
export function isNsisInstall(exePath: string = process.execPath, platform: string = process.platform): boolean {
    return platform === "win32" && fs.existsSync(path.join(path.dirname(exePath), "Uninstall psst.exe"));
}

async function downloadVerified(entry: LatestEntry): Promise<string> {
    const res = await net.fetch(PAGE + "files/" + encodeURIComponent(entry.file), { cache: "no-store" });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psst-update-"));
    const target = path.join(dir, entry.file);
    const hash = createHash("sha256");
    const out = fs.createWriteStream(target);
    const reader = res.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        if (!out.write(value)) await new Promise<void>((resolve) => out.once("drain", () => resolve()));
    }
    await new Promise<void>((resolve, reject) => out.end((e?: Error | null) => (e ? reject(e) : resolve())));
    const got = hash.digest("hex");
    if (got !== entry.sha256) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw new Error(`SHA-256 mismatch: ${got}, latest.json says ${entry.sha256}`);
    }
    return target;
}

async function installWindowsUpdate(entry: LatestEntry): Promise<void> {
    try {
        const installer = await downloadVerified(entry);
        console.log(`psst update: running ${installer} /S --updated --force-run`);
        spawn(installer, ["/S", "--updated", "--force-run"], { detached: true, stdio: "ignore" }).unref();
        app.quit();
    } catch (e) {
        console.log("psst update: automatic install failed, opening the download page:", e);
        void shell.openExternal(PAGE);
    }
}

export async function checkForPsstUpdate(): Promise<void> {
    const key = platformKey();
    const mine = installedBuild();
    if (!key || mine <= 0) {
        console.log(`psst update check: skipped (platform ${process.platform}, build ${mine})`);
        return;
    }
    try {
        const res = await net.fetch(LATEST, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const latest = (await res.json()) as Record<string, LatestEntry>;
        const remote = latest[key]?.build ?? 0;
        console.log(`psst update check: installed b${mine}, available b${remote}`);
        if (remote > mine && Notification.isSupported()) {
            const auto = key === "windows" && isNsisInstall() ? windowsInstallerOf(latest[key], mine) : null;
            const n = new Notification({
                title: "psst update available · Nová verzia psst",
                body: auto
                    ? `Build ${remote} is ready. Click to install, psst restarts. · Kliknutím ju nainštalujete, psst sa reštartuje.`
                    : `A new version (build ${remote}) is ready. Click to download. · Kliknutím ju stiahnete.`,
            });
            n.on("click", () => void (auto ? installWindowsUpdate(auto) : shell.openExternal(PAGE)));
            n.show();
        }
    } catch (e) {
        console.log("psst update check failed:", e);
    }
}

export function startPsstUpdateCheck(): void {
    setTimeout(() => void checkForPsstUpdate(), 60 * 1000);
    setInterval(() => void checkForPsstUpdate(), 24 * 60 * 60 * 1000).unref?.();
}
