import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openSnapshot, type Db } from "./db.js";

const PREFIX = "whatsapp-mcp-snapshot-";
const SUFFIXES = ["", "-wal", "-shm"] as const;
const MAX_ATTEMPTS = 3;
const MAX_MEDIA_BYTES = 200 * 1024 * 1024;

export interface SnapshotOptions {
  dbDir: string;
  dbFile: string;
  ttlSeconds: number;
}

export interface People {
  /** Saved contact names, by phone JID and by @lid JID. */
  names: ReadonlyMap<string, string>;
  /** Phone numbers by @lid JID. */
  phones: ReadonlyMap<string, string>;
  /** Names businesses registered with WhatsApp, by phone JID and by @lid JID. */
  businesses: ReadonlyMap<string, { name: string; verified: boolean }>;
}

export interface Snapshot {
  db: Db;
  people: People;
  dir: string;
  takenAt: number;
}

/** Errors whose message is safe and useful to show to the person. */
export class UserError extends Error {}

function errorCode(err: unknown): string {
  if (err && typeof err === "object" && "code" in err) return String((err as { code: unknown }).code);
  return err instanceof Error ? err.name : "unknown";
}

/**
 * Every folder a copy may have been left in. Apps start the server with or without TMPDIR, so os.tmpdir()
 * can be /tmp for one and the per-user folder for another.
 */
function tempDirs(): string[] {
  const dirs = [os.tmpdir(), "/tmp"];
  try {
    dirs.push(execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim());
  } catch {
    // The other two are still checked.
  }
  return [...new Set(dirs.filter((d) => d && fs.existsSync(d)).map((d) => fs.realpathSync(d)))];
}

function fingerprint(base: string): string {
  return ["", "-wal"]
    .map((s) => {
      const st = fs.statSync(base + s, { throwIfNoEntry: false });
      return st ? `${st.ino}:${st.size}:${st.mtimeMs}` : "none";
    })
    .join("|");
}

/** Together with copyMedia, the only code that touches the WhatsApp folder: it stats and copies files out. */
function copyFiles(source: string, target: string): boolean {
  const before = fingerprint(source);
  for (const suffix of SUFFIXES) {
    try {
      fs.copyFileSync(source + suffix, target + suffix);
      fs.chmodSync(target + suffix, 0o600);
    } catch (err) {
      // -wal and -shm do not exist when WhatsApp was closed cleanly.
      if (suffix !== "" && errorCode(err) === "ENOENT") continue;
      throw err;
    }
  }
  return fingerprint(source) === before;
}

/**
 * Run one query on a copy of a second WhatsApp database, then delete the copy straight away.
 * These only improve sender names, so failures are not fatal.
 */
function readOnce<Row>(dbDir: string, dir: string, file: string, sql: string): Row[] {
  const target = path.join(dir, path.basename(file));
  try {
    copyFiles(path.join(dbDir, file), target);
    const db = openSnapshot(target);
    try {
      return db.prepare<[], Row>(sql).all();
    } finally {
      db.close();
    }
  } catch (err) {
    console.error(`[whatsapp-mcp] ${file} unavailable: ${errorCode(err)}`);
    return [];
  } finally {
    for (const suffix of SUFFIXES) fs.rmSync(target + suffix, { force: true });
  }
}

function loadPeople(dbDir: string, dir: string): People {
  const names = new Map<string, string>();
  const phones = new Map<string, string>();
  const contacts = readOnce<{ jid: string | null; lid: string | null; name: string }>(
    dbDir, dir, "ContactsV2.sqlite",
    "SELECT ZWHATSAPPID AS jid, ZLID AS lid, ZFULLNAME AS name FROM ZWAADDRESSBOOKCONTACT WHERE ZFULLNAME <> ''",
  );
  for (const { jid, lid, name } of contacts) {
    if (jid) names.set(jid, name);
    if (lid) names.set(lid, name);
  }
  const accounts = readOnce<{ lid: string; phone: string }>(
    dbDir, dir, "LID.sqlite",
    "SELECT ZIDENTIFIER AS lid, ZPHONENUMBER AS phone FROM ZWAZACCOUNT WHERE ZIDENTIFIER <> '' AND ZPHONENUMBER <> ''",
  );
  for (const { lid, phone } of accounts) phones.set(lid, phone);
  const businesses = new Map<string, { name: string; verified: boolean }>();
  const registered = readOnce<{ jid: string | null; phoneJid: string | null; name: string; level: number | null }>(
    dbDir, dir, "Biz/Biz.sqlite",
    "SELECT ZJID AS jid, ZPHONENUMBERJID AS phoneJid, ZNAME AS name, ZVERIFICATIONLEVEL AS level FROM ZWABIZVERIFIEDNAMEDATA WHERE ZNAME <> ''",
  );
  for (const { jid, phoneJid, name, level } of registered) {
    // Level 1 is a small business whose name WhatsApp has not checked. Inferred from the data.
    const business = { name, verified: (level ?? 0) >= 2 };
    for (const id of [jid, phoneJid]) if (id) businesses.set(id, business);
  }
  return { names, phones, businesses };
}

export class SnapshotManager {
  private current: Snapshot | undefined;
  private mediaDir: string | undefined;
  private expiry: NodeJS.Timeout | undefined;

  constructor(private readonly options: SnapshotOptions) {
    this.removeStaleDirs();
  }

  /** Return a snapshot no older than the TTL, or than maxAgeSeconds. Synchronous, so no query can see a half-finished swap. */
  get(maxAgeSeconds = this.options.ttlSeconds): Snapshot {
    const old = this.current;
    if (old && Date.now() - old.takenAt < maxAgeSeconds * 1000) return old;

    let fresh: Snapshot;
    try {
      fresh = this.take();
    } catch (err) {
      const code = errorCode(err);
      console.error(`[whatsapp-mcp] snapshot failed: ${code}`);
      if (old) return old; // Every reply states its snapshot time, so stale data is visible.
      if (code === "EPERM" || code === "EACCES") {
        throw new UserError(
          "macOS blocked access to the WhatsApp folder. Give the app that runs this server Full Disk Access " +
            "(System Settings > Privacy & Security > Full Disk Access), then quit and reopen it.",
        );
      }
      if (code === "ENOENT") throw new UserError("WhatsApp database not found. Check dbDir and dbFile in config.json.");
      throw new UserError(`Could not take a snapshot of the WhatsApp database (${code}).`);
    }

    this.current = fresh;
    if (old) this.dispose(old);
    // An expired copy would be replaced anyway, so delete it instead of leaving it on disk while idle.
    clearTimeout(this.expiry);
    this.expiry = setTimeout(() => this.dropCurrent(), this.options.ttlSeconds * 1000);
    this.expiry.unref();
    return fresh;
  }

  close(): void {
    clearTimeout(this.expiry);
    this.dropCurrent();
    if (this.mediaDir) fs.rmSync(this.mediaDir, { recursive: true, force: true });
    this.mediaDir = undefined;
  }

  /**
   * Copy one downloaded media file into a private temp folder and return the copy's path, or undefined if
   * the file is gone. localPath comes from ZMEDIALOCALPATH, so it is checked: only a regular file that
   * really is inside Message/Media is copied, whatever ".." or symlinks the path contains.
   */
  copyMedia(localPath: string, name: string): string | undefined {
    try {
      const root = fs.realpathSync.native(path.join(this.options.dbDir, "Message", "Media"));
      const source = fs.realpathSync.native(path.join(this.options.dbDir, "Message", localPath));
      const st = fs.lstatSync(source);
      if (!source.startsWith(root + path.sep) || !st.isFile()) throw new UserError("That file is outside WhatsApp's media folder.");
      if (st.size > MAX_MEDIA_BYTES) throw new UserError("That file is too large to open here (over 200 MB).");
      this.mediaDir ??= fs.mkdtempSync(path.join(os.tmpdir(), `${PREFIX}${process.pid}-files-`));
      const target = path.join(this.mediaDir, path.basename(name));
      fs.copyFileSync(source, target, fs.constants.COPYFILE_FICLONE);
      fs.chmodSync(target, 0o600);
      return target;
    } catch (err) {
      if (errorCode(err) === "ENOENT") return undefined;
      throw err;
    }
  }

  private dropCurrent(): void {
    const old = this.current;
    this.current = undefined;
    if (old) this.dispose(old);
  }

  private take(): Snapshot {
    const source = path.join(this.options.dbDir, this.options.dbFile);
    for (let attempt = 1; ; attempt++) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${PREFIX}${process.pid}-`));
      let db: Db | undefined;
      try {
        const takenAt = Date.now();
        const target = path.join(dir, "ChatStorage.sqlite");
        const stable = copyFiles(source, target);
        // If WhatsApp wrote during every attempt, accept the last copy only if it passes the check below.
        if (stable || attempt >= MAX_ATTEMPTS) {
          db = openSnapshot(target);
          if (db.pragma("quick_check(1)", { simple: true }) === "ok") {
            return { db, people: loadPeople(this.options.dbDir, dir), dir, takenAt };
          }
          if (attempt >= MAX_ATTEMPTS) throw new Error("integrity check failed");
        }
      } catch (err) {
        db?.close();
        fs.rmSync(dir, { recursive: true, force: true });
        throw err;
      }
      db?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  private dispose(snapshot: Snapshot): void {
    try {
      snapshot.db.close();
    } finally {
      fs.rmSync(snapshot.dir, { recursive: true, force: true });
    }
  }

  /** Remove copies left by a server that was killed. Copies of servers still running are kept. */
  private removeStaleDirs(): void {
    const pattern = new RegExp(`^${PREFIX}(\\d+)-`);
    for (const dir of tempDirs()) {
      for (const name of fs.readdirSync(dir)) {
        const pid = Number(pattern.exec(name)?.[1]);
        if (!pid || pid === process.pid) continue;
        try {
          process.kill(pid, 0); // Signal 0 only checks that the process exists.
        } catch (err) {
          if (errorCode(err) === "ESRCH") this.removeStale(path.join(dir, name));
        }
      }
    }
  }

  private removeStale(dir: string): void {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.error(`[whatsapp-mcp] could not delete an old copy: ${errorCode(err)}`);
    }
  }
}
