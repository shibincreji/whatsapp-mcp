// Builds a small WhatsApp-shaped database with invented people, for the demo. It holds only the columns the server reads.
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const HOUR = 3600;
const DAY = 24 * HOUR;
const now = Date.now() / 1000 - 978307200; // Core Data time

function create(file, sql) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.exec(sql);
  return db;
}

export const EXCLUDED = "Surprise Party 🎁";

const personal = (name, number, messages) => ({ name, jid: `${number}@s.whatsapp.net`, type: 0, messages });
const group = (name, id, messages) => ({ name, jid: `${id}@g.us`, type: 1, messages });

// from: null is the user. ago is in seconds.
const chats = [
  personal("Anika Rao", "15550111", [
    { from: null, ago: 5 * HOUR, text: "Sent you the draft slides" },
    { from: "Anika Rao", ago: 3 * HOUR, text: "Looks good! Can you add the pricing page before Thursday?" },
  ]),
  personal("Dev Menon", "15550112", [
    { from: "Dev Menon", ago: 2 * DAY, pdf: "Rent agreement 2027.pdf", size: 482_000 },
    { from: "Dev Menon", ago: 26 * HOUR, text: "Did you get a chance to sign the rent agreement?" },
  ]),
  personal("Leela", "15550113", [
    { from: "Leela", ago: 7 * HOUR, text: "Reached home, thanks for the lift" },
    { from: null, ago: 6 * HOUR, text: "Anytime!" },
  ]),
  group("Sunday Football ⚽", "120363000000000001", [
    { from: "Imran", ago: 9 * HOUR, text: "Turf is booked, 7 am Sunday" },
    { from: "Tara", ago: 8.5 * HOUR, text: "I'm in. Who has the ball?" },
    { from: "Imran", ago: 8.4 * HOUR, text: "Still with Joel I think" },
    { from: "Joel", ago: 8 * HOUR, text: "Yes, I'll bring it. 200 each for the turf" },
  ]),
  group(EXCLUDED, "120363000000000002", [{ from: "Tara", ago: 1 * HOUR, text: "Nobody tell Leela" }]),
];

export function writeFakeWhatsApp(dir) {
  const db = create(
    path.join(dir, "ChatStorage.sqlite"),
    `CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY, ZPARTNERNAME TEXT, ZCONTACTJID TEXT, ZCONTACTIDENTIFIER TEXT,
       ZSESSIONTYPE INTEGER, ZUNREADCOUNT INTEGER DEFAULT 0, ZFLAGS INTEGER, ZHIDDEN INTEGER, ZREMOVED INTEGER);
     CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY, ZCHATSESSION INTEGER, ZISFROMME INTEGER, ZMESSAGEDATE REAL, ZMESSAGETYPE INTEGER,
       ZTEXT TEXT, ZMEDIAITEM INTEGER, ZGROUPMEMBER INTEGER, ZMESSAGEINFO INTEGER, ZGROUPEVENTTYPE INTEGER, ZSTARRED INTEGER, ZSTANZAID TEXT);
     CREATE TABLE ZWAMEDIAITEM (Z_PK INTEGER PRIMARY KEY, ZTITLE TEXT, ZAUTHORNAME TEXT, ZVCARDSTRING TEXT, ZFILESIZE INTEGER,
       ZMEDIALOCALPATH TEXT, ZMETADATA BLOB);
     CREATE TABLE ZWAMESSAGEINFO (Z_PK INTEGER PRIMARY KEY, ZRECEIPTINFO BLOB);
     CREATE TABLE ZWAGROUPMEMBER (Z_PK INTEGER PRIMARY KEY, ZMEMBERJID TEXT, ZCONTACTNAME TEXT, ZFIRSTNAME TEXT);
     CREATE TABLE ZWACHATPUSHCONFIG (ZJID TEXT, ZMUTEDUNTIL REAL);
     CREATE TABLE ZWAPROFILEPUSHNAME (ZJID TEXT, ZPUSHNAME TEXT);`,
  );
  const addChat = db.prepare("INSERT INTO ZWACHATSESSION (ZPARTNERNAME, ZCONTACTJID, ZSESSIONTYPE) VALUES (?, ?, ?)");
  const addMember = db.prepare("INSERT INTO ZWAGROUPMEMBER (ZMEMBERJID, ZCONTACTNAME) VALUES (?, ?)");
  const addFile = db.prepare("INSERT INTO ZWAMEDIAITEM (ZAUTHORNAME, ZVCARDSTRING, ZFILESIZE) VALUES (?, 'application/pdf', ?)");
  const addMessage = db.prepare(
    "INSERT INTO ZWAMESSAGE (ZCHATSESSION, ZISFROMME, ZMESSAGEDATE, ZMESSAGETYPE, ZTEXT, ZMEDIAITEM, ZGROUPMEMBER) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  for (const chat of chats) {
    const chatId = addChat.run(chat.name, chat.jid, chat.type).lastInsertRowid;
    for (const m of chat.messages) {
      const member = chat.type === 1 && m.from ? addMember.run(`${m.from.toLowerCase()}@lid`, m.from).lastInsertRowid : null;
      const file = m.pdf ? addFile.run(m.pdf, m.size).lastInsertRowid : null;
      addMessage.run(chatId, m.from ? 0 : 1, now - m.ago, m.pdf ? 8 : 0, m.text ?? null, file, member);
    }
  }
  db.close();

  create(path.join(dir, "ContactsV2.sqlite"), "CREATE TABLE ZWAADDRESSBOOKCONTACT (ZWHATSAPPID TEXT, ZLID TEXT, ZFULLNAME TEXT)").close();
  create(path.join(dir, "LID.sqlite"), "CREATE TABLE ZWAZACCOUNT (ZIDENTIFIER TEXT, ZPHONENUMBER TEXT)").close();
  create(
    path.join(dir, "Biz", "Biz.sqlite"),
    "CREATE TABLE ZWABIZVERIFIEDNAMEDATA (ZJID TEXT, ZPHONENUMBERJID TEXT, ZNAME TEXT, ZVERIFICATIONLEVEL INTEGER)",
  ).close();
}
