import { config } from "./config.js";
import { answer, remember } from "./brain.js";
import { describeLive } from "./liveinfo.js";

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Reconhece quando o bot é chamado: sempre com @ (ex.: @BOKINHAsp), maiúsculas ou minúsculas.
 * Vale o nome da conta vinculada e os apelidos de BOT_ALIASES.
 * Não confunde com e-mail (nome@site.com) nem com nomes maiores (@bokinhasp01 ≠ @bokinhasp).
 */
export function mentionMatcher(botName) {
  const names = [...new Set([botName, ...config.aliases].filter(Boolean).map((n) => n.replace(/^@/, "")))];
  if (!names.length) return () => false;
  const re = new RegExp(`(^|[^\\w@.])@(${names.map(escapeRe).join("|")})(?![\\w@]|\\.\\w)`, "i");
  return (text) => re.test(text);
}

async function send(platform, botName, reply, text, from, out) {
  try {
    await reply(out);
    remember(platform, botName || "bot", out);
    console.log(`[${platform}] ${from}: ${text}\n[${platform}] → ${out}`);
  } catch (err) {
    console.error(`[${platform}] falha ao enviar:`, err.message);
  }
}

/**
 * Cria o handler comum de mensagens de uma plataforma.
 * Cada plataforma chama onMessage({ user, text, reply }) para cada mensagem do chat.
 * Também liga as interações espontâneas (a cada X minutos comenta uma mensagem sorteada).
 */
export function makeHandler({ platform, botName, maxChars, randomEveryMs }) {
  const isMention = mentionMatcher(botName);
  let pool = []; // mensagens desde a última interação espontânea

  if (randomEveryMs > 0) {
    setInterval(async () => {
      const candidates = pool.filter((m) => !m.text.startsWith("!") && m.text.length >= 8);
      const distinctUsers = new Set(pool.map((m) => m.user)).size;
      pool = [];
      // só puxa papo com o chat movimentado (3+ mensagens de 2+ pessoas)
      if (candidates.length < 3 || distinctUsers < 2) return;
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      const prefix = `@${pick.user} `;
      const out = await answer({
        platform,
        user: pick.user,
        text: pick.text,
        maxChars: maxChars - prefix.length,
        liveInfo: () => describeLive(platform),
        spontaneous: true,
      });
      if (out) await send(platform, botName, pick.reply, pick.text, `${pick.user} (espontâneo)`, prefix + out);
    }, randomEveryMs);
  }

  return async ({ user, text, reply }) => {
    const u = user.replace(/^@/, "");
    const lower = u.toLowerCase();
    if (lower === botName || config.ignoreUsers.includes(lower)) return;

    remember(platform, u, text);
    if (!isMention(text)) {
      pool.push({ user: u, text, reply });
      if (pool.length > 200) pool.shift();
      return;
    }

    const prefix = `@${u} `;
    const out = await answer({
      platform,
      user: u,
      text,
      maxChars: maxChars - prefix.length,
      liveInfo: () => describeLive(platform),
    });
    if (out) await send(platform, botName, reply, text, u, prefix + out);
  };
}
