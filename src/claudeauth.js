// Login no Claude Console pelo navegador, usando o `ant` (Anthropic CLI).
// O SDK do Claude lê automaticamente a sessão salva pelo `ant auth login`.
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const CALLBACK_PORT = 54545;
const localBin = path.join(os.homedir(), ".local", "bin", "ant");
const ANT = fs.existsSync(localBin) ? localBin : "ant";

let loginProc = null;
let lastLogin = { state: "idle", error: null }; // idle | waiting | ok | error

export function antInstalled() {
  return ANT !== "ant" || process.env.PATH?.split(":").some((d) => fs.existsSync(path.join(d, "ant")));
}

function run(args, timeout = 15_000) {
  return new Promise((resolve) => {
    execFile(ANT, args, { timeout, env: process.env }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: `${stdout}${stderr}` }),
    );
  });
}

/**
 * Lê `ant auth status` e devolve qual credencial o bot vai usar.
 * { loggedIn, source, apiKeyOverrides }
 */
export async function claudeStatus() {
  const apiKey = Boolean(process.env.ANTHROPIC_API_KEY);
  if (!antInstalled()) return { antInstalled: false, loggedIn: apiKey, source: apiKey ? "Chave de API (.env)" : null, login: lastLogin };

  const { out } = await run(["auth", "status"]);
  const lines = out.split("\n");
  const start = lines.findIndex((l) => l.trim() === "Credentials");
  const block = [];
  for (let i = start + 1; start >= 0 && i < lines.length && lines[i].trim() !== ""; i++) block.push(lines[i].trim());
  const active = block.find((l) => l.startsWith("(active)"));
  const profileActive = Boolean(active && /^\(active\)\s*\*?\s*Profile/.test(active));
  const who = block.find((l) => l.startsWith("Logged in to"));
  let source = null;
  if (active && profileActive) {
    const m = who?.match(/^Logged in to (.+) as (\S+)/);
    source = m ? `Login do Console · ${m[1]} · ${m[2]}` : "Login do Console";
  } else if (active) {
    // nunca mostrar o valor da credencial, só o nome da origem
    source = /ANTHROPIC_API_KEY/.test(active) ? "Chave de API (.env)" : active.replace(/^\(active\)\s*\*?\s*/, "").split(/\s{2,}/)[0];
  }
  return {
    antInstalled: true,
    loggedIn: Boolean(active),
    source,
    profileLoggedIn: Boolean(who),
    apiKeyOverrides: apiKey,
    login: lastLogin,
  };
}

/** Começa o login. Devolve a URL que o navegador deve abrir. */
export function startClaudeLogin() {
  if (loginProc) loginProc.kill();
  lastLogin = { state: "waiting", error: null };

  return new Promise((resolve, reject) => {
    const proc = spawn(ANT, ["auth", "login", "--no-browser", "--callback-port", String(CALLBACK_PORT)], {
      env: process.env,
    });
    loginProc = proc;
    let buf = "";
    let sentUrl = false;

    const onData = (d) => {
      buf += d.toString();
      const m = buf.match(/https:\/\/\S+\/oauth\/authorize\?\S+/);
      if (m && !sentUrl) {
        sentUrl = true;
        resolve(m[0]);
      }
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);

    proc.on("error", (err) => {
      lastLogin = { state: "error", error: err.message };
      if (!sentUrl) reject(err);
    });
    proc.on("exit", (code) => {
      if (loginProc === proc) loginProc = null;
      if (code === 0) {
        lastLogin = { state: "ok", error: null };
        console.log("[painel] Claude: login feito");
      } else if (lastLogin.state === "waiting") {
        const msg = buf.trim().split("\n").pop() || `ant saiu com código ${code}`;
        lastLogin = { state: "error", error: code === null ? "Login cancelado" : msg };
      }
      if (!sentUrl) reject(new Error(buf.trim() || "o ant não devolveu o link de login"));
    });

    setTimeout(() => {
      if (!sentUrl) {
        proc.kill();
        reject(new Error("o ant demorou para responder"));
      }
    }, 15_000);
  });
}

export async function claudeLogout() {
  if (loginProc) loginProc.kill();
  lastLogin = { state: "idle", error: null };
  const r = await run(["auth", "logout"]);
  return r.ok;
}
