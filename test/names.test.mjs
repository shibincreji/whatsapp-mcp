import assert from "node:assert/strict";
import { test } from "node:test";
import Database from "better-sqlite3";
import { nameResolver } from "../dist/names.js";

// Made-up people only.
const db = new Database(":memory:");
db.exec(`CREATE TABLE ZWAPROFILEPUSHNAME (ZJID TEXT, ZPUSHNAME TEXT);
  CREATE TABLE ZWACHATSESSION (ZPARTNERNAME TEXT, ZCONTACTJID TEXT, ZCONTACTIDENTIFIER TEXT, ZSESSIONTYPE INTEGER);
  INSERT INTO ZWAPROFILEPUSHNAME VALUES ('1@lid', 'Profile One'), ('5@lid', 'Asha 🌸'), ('6@lid', 'Example Bank');
  INSERT INTO ZWACHATSESSION VALUES ('+1 555 0102', '2@lid', '15550102@s.whatsapp.net', 0);`);
const people = {
  names: new Map([["15550101@s.whatsapp.net", "Saved One"]]),
  phones: new Map([["7@lid", "15550107"]]),
  businesses: new Map([
    ["15550101@s.whatsapp.net", { name: "Business One", verified: true }],
    ["2@lid", { name: "Example Bank ", verified: true }],
    ["3@lid", { name: "Corner Shop", verified: false }],
  ]),
};
const names = nameResolver(db, people);
const check = (jids, chatName, name, label, source) => assert.deepEqual(names(jids, chatName), { name, label, source });

test("saved contact beats business and profile name, found through the other JID", () =>
  check(["1@lid", "15550101@s.whatsapp.net"], "+1 555 0101", "Saved One", "Saved One", "contact"));
test("chat name from WhatsApp counts as saved", () => check(["9@lid", null], "Ravi 🏍️", "Ravi 🏍️", "Ravi 🏍️", "contact"));
test("verified business keeps its number", () =>
  check(["2@lid", "15550102@s.whatsapp.net"], "\u202a+1 555 0102\u202c", "Example Bank", "Example Bank (+1 555 0102)", "business"));
test("sender lookup finds the chat's number", () => check(["15550102@s.whatsapp.net"], undefined, "Example Bank", "Example Bank (+1 555 0102)", "business"));
test("unchecked business name is marked", () => check(["3@lid"], "+1 555 0103", "~Corner Shop", "~Corner Shop (+1 555 0103)", "business"));
test("profile name is marked, so it cannot pass for a verified business", () =>
  check(["6@lid"], "+1 555 0106", "~Example Bank", "~Example Bank (+1 555 0106)", "profile"));
test("emoji survive", () => check(["5@lid"], "+1 555 0105", "~Asha 🌸", "~Asha 🌸 (+1 555 0105)", "profile"));
test("number, then raw JID", () => {
  check(["7@lid"], undefined, "+15550107", "+15550107", "number");
  check(["8@lid"], undefined, "8@lid", "8@lid", "number");
});
