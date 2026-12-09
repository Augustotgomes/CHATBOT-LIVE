import crypto from "node:crypto";
import http from "node:http";
import { config } from "../config.js";
import { getAccessToken, getAppToken } from "../oauth.js";
import { registerSender } from "../outbox.js";

// Kick oficial:
// - Leitura: webhooks (evento chat.message.sent) recebidos por um servidor local exposto por túnel.
// - Envio:   POST /public/v1/chat com o token da conta secundária.
const API = "https://api.kick.com/public/v1";
const WEBHOOK_PATH = "/kick/webhook";
const EVENT = "chat.message.sent";

export async function kickApi(path, { method = "GET", token, body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token ?? (await getAppToken("kick"))}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Kick ${method} ${path} ${res.status}: ${text}`);
  return text ? JSON.parse(text) : {};
}

// ───────── chave pública para conferir a assinatura dos webhooks ─────────
let publicKey = null;
async function fetchPublicKey() {
  const res = await fetch(`${API}/public-key`);
  const body = await res.json();
  const pem = body?.data?.public_key ?? body?.public_key;
  if (!pem) throw new Error(`Kick public-key: resposta inesperada ${JSON.stringify(body)}`);
  publicKey = crypto.createPublicKey(pem);
  return publicKey;
}

export function verifySignature(key, headers, rawBody) {
  const id = headers["kick-event-message-id"];
  const ts = headers["kick-event-message-timestamp"];
  const sig = headers["kick-event-signature"];
  if (!id || !ts || !sig) return false;
  const data = Buffer.from(`${id}.${ts}.${rawBody}`);
  try {
    return crypto.verify("sha256", data, key, Buffer.from(sig, "base64"));
  } catch {
    return false;
  }
}

/**
 * Servidor HTTP que recebe os webhooks da Kick.
 * getKey(forceRefresh) devolve a chave pública; onEvent(type, payload) recebe os eventos válidos.
 */
export function createWebhookServer({ getKey, onEvent, maxAgeMs = 10 * 60_000 }) {
  const seen = new Map(); // message-id -> timestamp (evita processar duas vezes)

  return http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url.startsWith(WEBHOOK_PATH)) {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 256 * 1024) req.destroy();
      else chunks.push(c);
    });
    req.on("end", async () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const h = req.headers;

      let ok = verifySignature(await getKey(false), h, raw);
      if (!ok) ok = verifySignature(await getKey(true), h, raw); // chave pode ter sido trocada
      const age = Date.now() - Date.parse(h["kick-event-message-timestamp"] ?? "");
      if (!ok || !(age < maxAgeMs)) {
        console.warn(`[kick] webhook recusado: ${!ok ? "assinatura inválida" : `atrasado (${Math.round(age / 1000)}s)`}`);
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200).end(); // responde rápido; processa depois

      const id = h["kick-event-message-id"];
      if (seen.has(id)) return;
      seen.set(id, Date.now());
      if (seen.size > 5000) for (const [k, t] of seen) if (Date.now() - t > maxAgeMs) seen.delete(k);

      try {
        onEvent(h["kick-event-type"], JSON.parse(raw));
      } catch (err) {
        console.error("[kick] webhook inválido:", err.message);
      }
    });
  });
}

// ───────── túnel (ngrok) ─────────
async function startTunnel(port) {
  if (!process.env.NGROK_AUTHTOKEN) {
    console.log(
      `[kick] NGROK_AUTHTOKEN vazio: usando seu próprio túnel apontando para http://localhost:${port}`,
    );
    return null;
  }
  const ngrok = await import("@ngrok/ngrok");
  const listener = await ngrok.forward({
    addr: port,
    authtoken_from_env: true,
    ...(config.kick.ngrokDomain ? { domain: config.kick.ngrokDomain } : {}),
  });
  return listener.url();
}

// ───────── inscrição no evento de chat ─────────
async function ensureSubscription(broadcasterUserId) {
  const list = await kickApi(`/events/subscriptions?broadcaster_user_id=${broadcasterUserId}`);
  const has = (list.data ?? []).some((s) => s.event === EVENT && s.method === "webhook");
  if (has) return false;
  const res = await kickApi("/events/subscriptions", {
    method: "POST",
    body: { broadcaster_user_id: broadcasterUserId, method: "webhook", events: [{ name: EVENT, version: 1 }] },
  });
  const err = res.data?.find((d) => d.error)?.error;
  if (err) throw new Error(`inscrição em ${EVENT} falhou: ${err}`);
  return true;
}

async function resolveBroadcasterId() {
  if (config.kick.broadcasterUserId) return Number(config.kick.broadcasterUserId);
  const body = await kickApi(`/channels?slug=${encodeURIComponent(config.kick.channel)}`);
  const id = body?.data?.[0]?.broadcaster_user_id;
  if (!id) throw new Error(`[kick] canal "${config.kick.channel}" não encontrado; preencha KICK_BROADCASTER_USER_ID`);
  return Number(id);
}

// Erros da Kick que têm causa conhecida: explica o que fazer em vez de só mostrar o código.
const KICK_ERRORS = {
  NO_LINKS_ERROR: "o chat do canal bloqueia links. Libere links no chat da Kick (ou torne o bot moderador) ou tire os links da mensagem",
  MAX_SPECIAL_CHARS_ERROR: "a mensagem tem sinais demais (a Kick aceita até 10)",
};

async function postChat(broadcasterUserId, content, replyToId) {
  const token = await getAccessToken("kick");
  try {
    await sendChat(token, broadcasterUserId, content, replyToId);
  } catch (err) {
    const code = Object.keys(KICK_ERRORS).find((k) => err.message.includes(k));
    if (code) err.message = `Kick recusou (${code}): ${KICK_ERRORS[code]}`;
    throw err;
  }
}

async function sendChat(token, broadcasterUserId, content, replyToId) {
  await kickApi("/chat", {
    method: "POST",
    token,
    body: {
      type: "user",
      broadcaster_user_id: broadcasterUserId,
      content,
      ...(replyToId ? { reply_to_message_id: replyToId } : {}),
    },
  });
}

// A Kick recusa mensagens com mais de 10 caracteres especiais (MAX_SPECIAL_CHARS_ERROR).
// Conta tudo que não é letra, número ou espaço (acentos são letras e não contam).
const MAX_SPECIAL = 10;
const isSpecial = (c) => !/[\p{L}\p{N}\s]/u.test(c);
const countSpecial = (t) => [...t].filter(isSpecial).length;

/** Reduz a pontuação em etapas, do menos ao mais importante, até caber no limite da Kick. */
export function fitKickSpecials(text) {
  const steps = [
    (t) => t.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, ""), // emojis
    (t) => t.replace(/["“”'‘’«»`*_~]/g, ""), // aspas e marcações
    (t) => t.replace(/([!?.])\1+/g, "$1").replace(/…/g, "."), // !!! → !, ... → .
    (t) => t.replace(/\s*[:;—–]\s*/g, " ").replace(/\s-\s/g, " "), // dois-pontos, travessões
    (t) => t.replace(/[()[\]{}]/g, ""), // parênteses
    (t) => t.replace(/,/g, ""), // vírgulas
  ];
  let out = text;
  for (const step of steps) {
    if (countSpecial(out) <= MAX_SPECIAL) break;
    out = step(out).replace(/\s{2,}/g, " ").trim();
  }
  // último recurso: tira os especiais que sobrarem, do fim para o começo, preservando o @ da menção
  if (countSpecial(out) > MAX_SPECIAL) {
    const chars = [...out];
    for (let i = chars.length - 1; i > 0 && countSpecial(chars.join("")) > MAX_SPECIAL; i--) {
      if (isSpecial(chars[i])) chars[i] = "";
    }
    out = chars.join("").replace(/\s{2,}/g, " ").trim();
  }
  // tira pontuação que ficou solta entre espaços (ex.: "incrível! . de")
  return out.replace(/\s+[!?.,;:]+(?=\s|$)/g, "").replace(/\s{2,}/g, " ").trim();
}

// Envia a mensagem inteira (links e @ intactos). Só corta sinais se a Kick recusar por excesso deles.
async function sendMessage(broadcasterUserId, content, replyToId) {
  try {
    await postChat(broadcasterUserId, content, replyToId);
  } catch (err) {
    const text = fitKickSpecials(content);
    if (!err.message.includes("MAX_SPECIAL_CHARS_ERROR") || text === content) throw err;
    console.warn(`[kick] a Kick recusou por sinais demais (limite 10); enviado assim: ${text}`);
    await postChat(broadcasterUserId, text, replyToId);
  }
}

// "[emote:37226:KEKW]" -> "KEKW"
const stripEmotes = (s) => s.replace(/\[emote:\d+:([^\]]+)\]/g, "$1");

export async function startKick(onMessage) {
  const broadcasterUserId = await resolveBroadcasterId();
  await fetchPublicKey();

  const server = createWebhookServer({
    getKey: async (refresh) => (refresh ? fetchPublicKey() : publicKey),
    onEvent: (type, p) => {
      if (process.env.DEBUG_CHAT) console.log(`[kick] (debug) evento ${type}: ${p?.sender?.username}: ${p?.content}`);
      if (type !== EVENT) return;
      if (p?.broadcaster?.user_id && Number(p.broadcaster.user_id) !== broadcasterUserId) return;
      const user = p?.sender?.username;
      if (!user || !p.content) return;
      onMessage({
        user,
        text: stripEmotes(p.content),
        reply: (out) => sendMessage(broadcasterUserId, out, p.message_id),
      });
    },
  });
  const port = config.kick.webhookPort;
  await new Promise((r) => server.listen(port, r));

  const url = await startTunnel(port);
  if (url) {
    console.log(`[kick] túnel ativo. URL do webhook no app da Kick (Enable Webhooks): ${url}${WEBHOOK_PATH}`);
  }

  registerSender("kick", (out) => sendMessage(broadcasterUserId, out));

  let subscribed = false;
  const check = async () => {
    try {
      const created = await ensureSubscription(broadcasterUserId);
      if (!subscribed) console.log(`[kick] ouvindo o chat de ${config.kick.channel} via webhook${created ? " (inscrição criada)" : ""}`);
      subscribed = true;
    } catch (err) {
      subscribed = false;
      const hint = /webhook not enabled/i.test(err.message)
        ? `ligue "Enable Webhooks" no app da Kick com a URL ${url ? url + WEBHOOK_PATH : "do seu túnel"}`
        : err.message;
      console.error(`[kick] ainda não estou recebendo o chat: ${hint}. Tento de novo em 1 min.`);
    }
    // enquanto falhar, tenta a cada minuto; depois confere a cada 30 min (a Kick remove inscrições de webhooks com falha)
    setTimeout(check, subscribed ? 30 * 60_000 : 60_000);
  };
  await check();
}
