// Timers: mandam mensagens prontas no chat a cada X minutos, nas plataformas escolhidas.
// A contagem começa quando a plataforma conecta (ou quando o timer é criado), então nada
// é enviado logo de cara ao ligar o bot.
import { remember } from "./brain.js";
import { isLive } from "./liveinfo.js";
import { senderFor } from "./outbox.js";
import { getSettings } from "./settings.js";

const TICK_MS = 15_000;
const lastSent = new Map(); // "timerId:plataforma" -> horário do último envio (ou do início da contagem)

export function fit(text, maxChars) {
  return text.length > maxChars ? text.slice(0, maxChars - 1).replace(/\s+\S*$/, "") + "…" : text;
}

async function tick() {
  const now = Date.now();
  const { timers } = getSettings();
  const active = new Set();

  for (const t of timers) {
    if (!t.enabled) continue;
    for (const platform of t.platforms) {
      const s = senderFor(platform);
      const key = `${t.id}:${platform}`;
      if (!s) {
        lastSent.delete(key); // desconectada: recomeça a contagem quando voltar
        continue;
      }
      active.add(key);
      if (!lastSent.has(key)) {
        lastSent.set(key, now);
        continue;
      }
      if (now - lastSent.get(key) < t.intervalMinutes * 60_000) continue;
      lastSent.set(key, now);
      // offline: não envia e recomeça a contagem (null = não deu para saber, envia mesmo assim)
      if (t.onlyWhenLive && (await isLive(platform)) === false) continue;
      const out = fit(t.message, s.maxChars ?? 200);
      try {
        await s.say(out);
        remember(platform, s.botName || "bot", out);
        console.log(`[${platform}] (timer) → ${out}`);
      } catch (err) {
        console.error(`[${platform}] timer falhou:`, err.message);
      }
    }
  }
  // esquece timers apagados ou desligados
  for (const key of lastSent.keys()) if (!active.has(key)) lastSent.delete(key);
}

export function startTimers() {
  setInterval(() => tick().catch((e) => console.error("[timers]", e.message)), TICK_MS);
}
