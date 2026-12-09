import { config } from "../config.js";
import { getAccessToken } from "../oauth.js";
import { registerSender, unregisterSender } from "../outbox.js";

// YouTube Data API v3. Cota padrão: 10.000 unidades/dia.
// Custos aproximados: ler o chat = 5, enviar mensagem = 50, procurar a live = 2.
const API = "https://www.googleapis.com/youtube/v3";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Dados da live atual no YouTube (lidos por liveinfo.js). null quando não há live. */
export let youtubeLive = null;

async function yt(path, params = {}, { method = "GET", body } = {}) {
  const token = await getAccessToken("youtube");
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`YouTube ${path} ${res.status}: ${json?.error?.message ?? ""}`);
    err.status = res.status;
    err.reason = json?.error?.errors?.[0]?.reason;
    throw err;
  }
  return json;
}

// Procura a live ativa olhando os últimos envios do canal (a live aparece lá).
// Custa 2 unidades por tentativa, contra 100 da busca (/search).
async function findLiveChatId() {
  let announced = false;
  while (true) {
    try {
      let ids = config.youtube.videoId ? [config.youtube.videoId] : [];
      if (!ids.length) {
        const uploads = "UU" + config.youtube.channelId.slice(2);
        const pl = await yt("/playlistItems", { part: "contentDetails", playlistId: uploads, maxResults: "5" });
        ids = (pl.items ?? []).map((i) => i.contentDetails?.videoId).filter(Boolean);
      }
      if (ids.length) {
        const v = await yt("/videos", { part: "snippet,liveStreamingDetails", id: ids.join(",") });
        const item = (v.items ?? []).find((i) => i.liveStreamingDetails?.activeLiveChatId && !i.liveStreamingDetails?.actualEndTime);
        if (item) {
          youtubeLive = {
            title: item.snippet?.title ?? null,
            startedAt: item.liveStreamingDetails?.actualStartTime ?? null,
          };
          return item.liveStreamingDetails.activeLiveChatId;
        }
      }
      if (!announced) {
        console.log("[youtube] nenhuma live ativa; verificando a cada 2 min");
        announced = true;
      }
    } catch (err) {
      console.error("[youtube] erro procurando a live:", err.message);
      if (err.reason === "quotaExceeded") await sleep(55 * 60_000);
    }
    await sleep(2 * 60_000);
  }
}

async function pollChat(liveChatId, selfChannelId, onMessage) {
  const send = (text) =>
    yt("/liveChat/messages", { part: "snippet" }, {
      method: "POST",
      body: { snippet: { liveChatId, type: "textMessageEvent", textMessageDetails: { messageText: text } } },
    });

  registerSender("youtube", send);

  let pageToken;
  let first = true;
  while (true) {
    let res;
    try {
      res = await yt("/liveChat/messages", {
        liveChatId,
        part: "snippet,authorDetails",
        maxResults: "200",
        ...(pageToken ? { pageToken } : {}),
      });
    } catch (err) {
      if (["liveChatEnded", "liveChatNotFound", "liveChatDisabled", "forbidden"].includes(err.reason) || err.status === 404) {
        console.log("[youtube] chat encerrado:", err.reason ?? err.status);
        return;
      }
      if (err.reason === "quotaExceeded") {
        console.error("[youtube] cota diária esgotada, pausando 1h");
        await sleep(60 * 60_000);
      } else {
        console.error("[youtube] erro lendo o chat:", err.message);
        await sleep(30_000);
      }
      continue;
    }

    pageToken = res.nextPageToken;
    if (!first) {
      for (const item of res.items ?? []) {
        if (item.snippet?.type !== "textMessageEvent") continue;
        if (item.authorDetails?.channelId === selfChannelId) continue;
        onMessage({
          user: item.authorDetails?.displayName ?? "alguém",
          text: item.snippet.displayMessage ?? "",
          reply: send,
        });
      }
    }
    first = false; // ignora o histórico antigo ao entrar
    await sleep(Math.max(res.pollingIntervalMillis ?? 0, config.youtube.minPollMs));
  }
}

export async function startYoutube(onMessage) {
  const me = await yt("/channels", { part: "id", mine: "true" });
  const selfChannelId = me.items?.[0]?.id;

  (async () => {
    while (true) {
      const liveChatId = await findLiveChatId();
      console.log("[youtube] conectado no chat da live");
      await pollChat(liveChatId, selfChannelId, onMessage);
      unregisterSender("youtube");
      youtubeLive = null;
      if (config.youtube.videoId) {
        console.log("[youtube] live do YOUTUBE_VIDEO_ID terminou; parando o YouTube");
        return;
      }
    }
  })();
}
