// Exécute une commande shell sur l'hôte Jupyter (dpe@dpe-serv) et imprime sa sortie.
// Usage : node tmp/sh.cjs "commande" [timeout_ms]
const fs = require("fs");
const WebSocket = require("ws");

const cookie = fs
  .readFileSync("/tmp/cj.txt", "utf8")
  .split("\n")
  .filter((l) => l && (!l.startsWith("#") || l.startsWith("#HttpOnly_")))
  .map((l) => l.replace(/^#HttpOnly_/, "").split("\t"))
  .filter((p) => p.length >= 7)
  .map((p) => `${p[5]}=${p[6]}`)
  .join("; ");
const xsrf = decodeURIComponent((cookie.match(/_xsrf=([^;]+)/) || [])[1] || "");

const cmd = process.argv[2];
const timeout = Number(process.argv[3] || 120000);
const strip = (s) =>
  s
    .replace(/\u001b\][^\u0007]*\u0007/g, "")
    .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, "")
    .replace(/\r/g, "");
const M = `@@END${Date.now()}@@`;

async function clearTerminals() {
  const list = await fetch("http://102.16.234.114:11234/api/terminals", {
    headers: { Cookie: cookie },
  }).then((res) => res.json());
  for (const t of list) {
    await fetch(`http://102.16.234.114:11234/api/terminals/${t.name}`, {
      method: "DELETE",
      headers: { Cookie: cookie, "X-XSRFToken": xsrf },
    });
  }
}

(async () => {
  // Le serveur plafonne à 5 terminaux : on libère avant de créer le nôtre.
  await clearTerminals();
  const r = await fetch("http://102.16.234.114:11234/api/terminals", {
    method: "POST",
    headers: { Cookie: cookie, "X-XSRFToken": xsrf },
  });
  const { name } = await r.json();
  const ws = new WebSocket(`ws://102.16.234.114:11234/terminals/websocket/${name}`, {
    headers: { Cookie: cookie },
  });

  let buf = "";
  let sent = false;
  const send = () => {
    if (sent) return;
    sent = true;
    ws.send(JSON.stringify(["stdin", `${cmd}; echo ${M}$?\n`]));
  };

  const timer = setTimeout(() => {
    fs.writeSync(1, strip(buf) + "\n");
    console.error("[timeout]");
    process.exit(124);
  }, timeout);

  ws.on("open", () => {
    send();
    // Le pty peut ignorer le premier envoi : on répète une fois.
    setTimeout(() => {
      if (!buf) {
        sent = false;
        send();
      }
    }, 1500);
  });

  ws.on("message", (data) => { console.error("[raw]", data.toString().slice(0,100));
    let msgs;
    try {
      msgs = JSON.parse(data.toString());
      if (typeof msgs === "string") msgs = JSON.parse(msgs);
    } catch {
      return;
    }
    if (!Array.isArray(msgs)) return;

    for (const m of msgs) {
      if (m[0] === "stdout" && typeof m[1] === "string") buf += m[1];
    }

    const txt = strip(buf);
    const i = txt.lastIndexOf(M); console.error("[i]", i, JSON.stringify(txt.slice(-60)));
    if (i < 0) return;
    const match = txt.slice(i + M.length).match(/^(\d+)\n/);
    if (!match) return;

    clearTimeout(timer);
    const body = txt.slice(0, i).split("\n").slice(1).join("\n");
    fs.writeSync(1, body.replace(/\n+$/, "") + "\n");
    ws.close();
    process.exit(Number(match[1]));
  });

  ws.on("error", (e) => {
    console.error("[ws]", e.message);
    process.exit(1);
  });
})();
