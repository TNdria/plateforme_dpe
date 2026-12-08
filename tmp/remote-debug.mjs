// Exécute une commande shell sur l'hôte Jupyter (user dpe@dpe-serv) et imprime sa sortie.
// Usage : node tmp/remote.mjs "commande" [timeout_ms]
import fs from "node:fs";
import WebSocket from "ws";

const BASE = "http://102.16.234.114:11234";
const WS = "ws://102.16.234.114:11234";
const cookieJar = "/tmp/cj.txt";

const cookie = fs
  .readFileSync(cookieJar, "utf8")
  .split("\n")
  .filter((l) => l && (!l.startsWith("#") || l.startsWith("#HttpOnly_")))
  .map((l) => l.replace(/^#HttpOnly_/, "").split("\t"))
  .filter((p) => p.length >= 7)
  .map((p) => `${p[5]}=${p[6]}`)
  .join("; ");
const xsrf = decodeURIComponent(cookie.match(/_xsrf=([^;]+)/)?.[1] ?? "");

const command = process.argv[2];
const timeoutMs = Number(process.argv[3] ?? 120000);
const marker = `__DONE${Date.now()}__`;

const stripAnsi = (s) =>
  s
    .replace(/\u001b\][^\u0007]*\u0007/g, "")
    .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, "")
    .replace(/\r/g, "");

const created = await fetch(`${BASE}/api/terminals`, {
  method: "POST",
  headers: { Cookie: cookie, "X-XSRFToken": xsrf },
});
if (!created.ok) {
  console.error("terminal creation failed", created.status, await created.text());
  process.exit(1);
}
const { name } = await created.json();

const ws = new WebSocket(`${WS}/terminals/websocket/${name}`, { headers: { Cookie: cookie } });
let buffer = "";

const timer = setTimeout(() => {
  console.log(stripAnsi(buffer));
  console.error(`[timeout ${timeoutMs}ms]`);
  process.exit(124);
}, timeoutMs);

ws.on("open", () => { console.error("OPENED");
  ws.send(JSON.stringify(["stdin", `${command}; echo ${marker}$?\n`]));
});

ws.on("message", (data) => { console.error("RAW", data.toString().slice(0,120));
  let msgs;
  try {
    msgs = JSON.parse(data.toString());
  } catch {
    return;
  }
  for (const msg of msgs) {
    if (msg[0] !== "stdout") continue;
    buffer += msg[1];
    const text = stripAnsi(buffer);
    // Le marqueur apparaît aussi dans l'écho de la commande : on prend la dernière occurrence.
    const idx = text.lastIndexOf(marker);
    if (idx === -1) continue;
    const after = text.slice(idx + marker.length);
    if (!/^\d*\n/.test(after)) continue;

    const exit = after.split("\n")[0].trim();
    const out = text.slice(0, idx);
    // Retire la première ligne (écho de la commande) et les invites.
    const lines = out.split("\n").slice(1);
    clearTimeout(timer);
    process.stdout.write(lines.join("\n").replace(/\n+$/, "") + "\n");
    process.exit(exit === "0" ? 0 : Number(exit) || 1);
  }
});

ws.on("error", (e) => {
  console.error("ws error", e.message);
  process.exit(1);
});
