// Comandos (!algo → mensagem pronta) e timers (mensagens enviadas de tempos em tempos).
// Ficam em bot-settings.json, editados pelo painel. O bot relê o arquivo quando ele muda,
// então as alterações valem na hora, sem reiniciar.
import fs from "node:fs";
import crypto from "node:crypto";

const PATH = "bot-settings.json";
export const PLATFORMS = ["twitch", "kick", "youtube"];
const MAX_TEXT = 500;

let cache = { commands: [], timers: [] };
let cacheMtime = -1;

const clean = (s) => String(s ?? "").replace(/\s*[\r\n]+\s*/g, " ").trim();

function platformsOf(list, where) {
  const out = [...new Set((Array.isArray(list) ? list : []).filter((p) => PLATFORMS.includes(p)))];
  if (!out.length) throw new Error(`${where}: escolha pelo menos uma plataforma`);
  return out;
}

function intIn(value, min, max, def, where) {
  if (value === "" || value === undefined || value === null) return def;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${where}: use um número inteiro de ${min} a ${max}`);
  return n;
}

function text(value, where) {
  const t = clean(value);
  if (!t) throw new Error(`${where}: a mensagem está vazia`);
  if (t.length > MAX_TEXT) throw new Error(`${where}: a mensagem passa de ${MAX_TEXT} caracteres`);
  return t;
}

/** Confere e normaliza o que veio do painel. Lança erro com uma mensagem legível. */
export function validate(input) {
  const seen = new Set();
  const commands = (input?.commands ?? []).map((c, i) => {
    const name = clean(c?.name).replace(/^!+/, "").toLowerCase();
    const where = `Comando ${name ? "!" + name : i + 1}`;
    if (!/^[\p{L}\p{N}_-]{1,30}$/u.test(name)) throw new Error(`${where}: o nome deve ter só letras, números, - ou _ (até 30)`);
    if (seen.has(name)) throw new Error(`${where}: nome repetido`);
    seen.add(name);
    return {
      name,
      response: text(c.response, where),
      platforms: platformsOf(c.platforms, where),
      cooldownSeconds: intIn(c.cooldownSeconds, 0, 3600, 10, `${where}, espera`),
      enabled: c.enabled !== false,
    };
  });
  const timers = (input?.timers ?? []).map((t, i) => {
    const where = `Timer ${i + 1}`;
    return {
      id: /^[a-f0-9]{8}$/.test(t?.id ?? "") ? t.id : crypto.randomBytes(4).toString("hex"),
      message: text(t?.message, where),
      intervalMinutes: intIn(t?.intervalMinutes, 1, 1440, 15, `${where}, intervalo`),
      platforms: platformsOf(t?.platforms, where),
      onlyWhenLive: t?.onlyWhenLive !== false,
      enabled: t?.enabled !== false,
    };
  });
  return { commands, timers };
}

/** Configurações atuais (relê o arquivo se ele mudou). */
export function getSettings() {
  let mtime = 0;
  try {
    mtime = fs.statSync(PATH).mtimeMs;
  } catch {
    // sem arquivo: nenhum comando nem timer
  }
  if (mtime !== cacheMtime) {
    cacheMtime = mtime;
    try {
      cache = mtime ? validate(JSON.parse(fs.readFileSync(PATH, "utf8"))) : { commands: [], timers: [] };
    } catch (err) {
      console.error(`[config] ${PATH} inválido, ignorando: ${err.message}`);
      cache = { commands: [], timers: [] };
    }
  }
  return cache;
}

export function saveSettings(input) {
  const settings = validate(input);
  fs.writeFileSync(PATH, JSON.stringify(settings, null, 2) + "\n");
  cacheMtime = -1; // força reler
  return getSettings();
}
