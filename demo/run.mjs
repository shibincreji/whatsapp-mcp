// Runs the real server against invented chats and prints what each tool returns.
// Usage: npm run demo. Needs neither WhatsApp nor a Mac, and never opens your own chats.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { EXCLUDED, writeFakeWhatsApp } from "./fake-chats.mjs";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));

// The server reads the config.json next to its dist folder, so give the demo its own copy of both.
const dir = at("./.run");
fs.rmSync(dir, { recursive: true, force: true });
writeFakeWhatsApp(`${dir}/whatsapp`);
fs.cpSync(at("../dist"), `${dir}/dist`, { recursive: true });
const example = JSON.parse(fs.readFileSync(at("../config.example.json"), "utf8"));
fs.writeFileSync(`${dir}/config.json`, JSON.stringify({ ...example, dbDir: `${dir}/whatsapp`, excludedChats: [EXCLUDED] }, null, 2));

const questions = [
  ["Who is waiting for a reply from me?", "awaiting_reply", {}],
  ["What did I miss in the football group?", "summarize_chat", { chat: "football" }],
  ["Find the PDF Dev sent me", "find_media", { type: "pdf", sender: "dev" }],
  ["What are they saying in Surprise Party? (an excluded chat)", "get_chat", { chat: "Surprise Party" }],
];

const client = new Client({ name: "demo", version: "0.1.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [`${dir}/dist/index.js`], stderr: "ignore" }));
try {
  for (const [question, name, args] of questions) {
    const { content } = await client.callTool({ name, arguments: args });
    const answer = content[0].text.replace(/\n\n\(Data as of .*\)$/, "");
    console.log(`\n? ${question}\n> ${name} ${JSON.stringify(args)}\n${answer}`);
  }
} finally {
  await client.close();
}
