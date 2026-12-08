// Exécute une commande sur l'hôte Jupyter et relit sa sortie via /api/contents.
// Usage : node tmp/run.cjs "commande" [timeout_ms]
const fs = require("fs");
const WebSocket = require("ws");

const BASE = "http://102.16.234.114:11234";
const OUT = "cmd_out.txt";
const EXIT = "cmd_exit.txt";

const cookie = fs
  .readFileSync("/tmp/cj.txt", "utf8")
  .split("\n")
  .filter((l) => l && (!l.startsWith("#") || l.startsWith("#HttpOnly_")))
  .map((l) => l.replace(/^#HttpOnly_/, "").split("\t"))
  .filter((p) => p.length >= 7)
  .map((p) => `${p[5]}=${p[6]}`)
  .join("; ");
const xsrf = decodeURIComponent(cookie.match(/_xsrf=([^;]+)/)?.[1] ?? "");

const command = process.argv[2];
const timeoutMs = Number(process.argv[3] ?? 120000);

async function readFile(path) {
  const r = await fetch(`${BASE}/api/contents/${path}?content=1&ts=${Date.now()}`, {
    headers: { Cookie: cookie },
  });
  if (!r.ok) return null;
  const body = await r.json();
  if (!body.content) return null;
  return Buffer.from(body.content, "base64").toString("utf8");
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

(async () => {
  const created = await fetch(`${BASE}/api/terminals`, {
    method: "POST",
    headers: { Cookie: cookie, "X-XSRFToken": xsrf },
  });
  if (!created.ok) {
    console.error("terminal creation failed", created.status, await created.text());
    process.exit(1);
  }
  const { name } = await created.json();

  const marker = `DONE${Date.now()}`;
  const script = [
    `rm -f $HOME/${OUT} $HOME/${EXIT}`,
    `{ ${command} ; } > $HOME/${OUT} 2>&1`,
    `echo $? > $HOME/${EXIT}`,
    `echo ${marker}`,
  ].join("; ");

  const ws = new WebSocket(`${BASE.replace("http", "ws")}/terminals/websocket/${name}`, {
    headers: { Cookie: cookie },
  });
  let seen = false;
  ws.on("open", () => ws.send(JSON.stringify(["stdin", `${script}\n`])));
  ws.on("message", (data) => {
    if (!seen && data.toString().includes(marker)) {
      seen = true;
      setTimeout(() => ws.close(), 100);
    }
  });

  const started = Date.now();
  let exitCode = null;
  while (Date.now() - started < timeoutMs) {
    await sleep(400);
    const exit = await readFile(EXIT);
    if (exit !== null && exit.trim() !== "") {
      exitCode = Number(exit.trim());
      break;
    }
  }

  const out = await readFile(OUT);
  if (out !== null) process.stdout.write(out);
  try {
    ws.close();
  } catch {}

  if (exitCode === null) {
    console.error("[timeout]");
    process.exit(124);
  }
  process.exit(exitCode === 0 ? 0 : exitCode);
})();
