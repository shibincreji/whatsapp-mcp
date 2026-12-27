import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { businessText } from "./business.js";
import { callText, pollText, quotedId, quotedSender } from "./details.js";

export type Db = Database.Database;

/** Name of WhatsApp's own folder. Nothing below a folder with this name may be opened. */
const WHATSAPP_FOLDER = "group.net.whatsapp.whatsapp.shared";

function assertNotWhatsAppPath(p: string): void {
  const parts = p.toLowerCase().split(path.sep);
  if (parts.includes(WHATSAPP_FOLDER)) {
    throw new Error("Refusing to open a database inside the WhatsApp folder. Only snapshot copies may be opened.");
  }
}

/**
 * Open a snapshot copy, read-only. Throws for any path inside the WhatsApp
 * folder, including through "..", different letter case, or a symlink.
 */
export function openSnapshot(file: string): Db {
  const resolved = path.resolve(file);
  assertNotWhatsAppPath(resolved);
  const real = fs.realpathSync.native(resolved);
  assertNotWhatsAppPath(real);

  const db = new Database(real, { readonly: true, fileMustExist: true });
  try {
    db.pragma("query_only = ON");
    // SQLite's LIKE only folds ASCII case, so do the case-insensitive match in JS.
    db.function("ci_contains", { deterministic: true }, (text: unknown, needle: unknown) =>
      typeof text === "string" && typeof needle === "string" && text.toLowerCase().includes(needle) ? 1 : 0,
    );
    const readers = { business_text: businessText, call_text: callText, poll_text: pollText, quoted_id: quotedId, quoted_sender: quotedSender };
    for (const [name, reader] of Object.entries(readers)) db.function(name, { deterministic: true }, reader);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}
