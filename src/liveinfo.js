// Busca título, categoria e há quanto tempo a live está no ar, para o Claude saber o que está rolando.
// Resultado guardado por alguns minutos: as plataformas só são consultadas quando alguém marca o bot.
import { config } from "./config.js";
import { getAppToken } from "./oauth.js";
import { kickApi } from "./platforms/kick.js";
import { youtubeLive } from "./platforms/youtube.js";

const CACHE_MS = 3 * 60_000;
const cache = new Map(); // plataforma -> { at, info }

async function twitchInfo() {
  const { channel, clientId } = config.twitch;
  if (!channel || !clientId) return null;
  const headers = { Authorization: `Bearer ${await getAppToken("twitch")}`, "Client-Id": clientId };
  const get = async (path) => {
    const res = await fetch(`https://api.twitch.tv/helix${path}`, { headers });
    if (!res.ok) throw new Error(`Twitch ${path} ${res.status}`);
    return (await res.json()).data ?? [];
  };

  const [stream] = await get(`/streams?user_login=${encodeURIComponent(channel)}`);
  if (stream) {
    return { live: true, title: stream.title, category: stream.game_name, startedAt: stream.started_at, viewers: stream.viewer_count };
  }
  // offline: título e categoria configurados no canal
  const [user] = await get(`/users?login=${encodeURIComponent(channel)}`);
  if (!user) return null;
  const [ch] = await get(`/channels?broadcaster_id=${user.id}`);
  return ch ? { live: false, title: ch.title, category: ch.game_name } : null;
}

async function kickInfo() {
  const { channel, clientId } = config.kick;
  if (!channel || !clientId) return null;
  const body = await kickApi(`/channels?slug=${encodeURIComponent(channel)}`);
  const ch = body?.data?.[0];
  if (!ch) return null;
  return {
    live: Boolean(ch.stream?.is_live),
    title: ch.stream_title ?? null,
    category: ch.category?.name ?? null,
    startedAt: ch.stream?.start_time ?? null,
    viewers: ch.stream?.viewer_count ?? null,
  };
}

function youtubeInfo() {
  return youtubeLive ? { live: true, title: youtubeLive.title, category: null, startedAt: youtubeLive.startedAt } : null;
}

const fetchers = { twitch: twitchInfo, kick: kickInfo, youtube: youtubeInfo };

async function cached(platform) {
  const hit = cache.get(platform);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.info;
  let info = null;
  try {
    info = await Promise.race([
      fetchers[platform](),
      new Promise((_, rej) => setTimeout(() => rej(new Error("demorou demais")), 4000)),
    ]);
  } catch (err) {
    console.warn(`[live] não consegui ler a live na ${platform}:`, err.message);
    if (hit) return hit.info; // usa o último valor conhecido
  }
  cache.set(platform, { at: Date.now(), info });
  return info;
}

function since(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!(ms > 0)) return null;
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h ? `${h}h${String(m).padStart(2, "0")}` : `${m} min`;
}

/**
 * Texto curto descrevendo a live, para ir no prompt do Claude.
 * Usa os dados da própria plataforma e completa com as outras (a live costuma ser a mesma em todas).
 */
export async function describeLive(platform) {
  const order = [platform, ...Object.keys(fetchers).filter((p) => p !== platform)];
  const infos = (await Promise.all(order.map(async (p) => [p, await cached(p)]))).filter(([, i]) => i);
  if (!infos.length) return "";

  const pick = (key) => infos.map(([, i]) => i[key]).find((v) => v != null && v !== "");
  const live = infos.some(([, i]) => i.live);
  const lines = [];
  lines.push(`Status: ${live ? "AO VIVO agora" : "offline no momento"}`);
  const title = pick("title");
  if (title) lines.push(`Título da live: ${title}`);
  const category = pick("category");
  if (category) lines.push(`Categoria / jogo: ${category}`);
  const started = live && pick("startedAt");
  if (started && since(started)) lines.push(`No ar há: ${since(started)}`);
  const onlineIn = infos.filter(([, i]) => i.live).map(([p]) => p);
  if (onlineIn.length) lines.push(`Transmitindo em: ${onlineIn.join(", ")}`);
  return lines.join("\n");
}

/** A live está no ar nesta plataforma? true/false, ou null se não deu para saber. */
export async function isLive(platform) {
  const info = await cached(platform);
  return info ? Boolean(info.live) : null;
}
