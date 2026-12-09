import { config } from "./config.js";
import { startTwitch } from "./platforms/twitch.js";
import { startKick } from "./platforms/kick.js";
import { startYoutube } from "./platforms/youtube.js";
import { startPanel } from "./panel.js";
import { linkedAccount } from "./oauth.js";
import { makeHandler } from "./chat.js";
import { describeSender } from "./outbox.js";
import { startTimers } from "./timers.js";

await startPanel().catch((e) => console.error("[painel] não abriu:", e.code === "EADDRINUSE" ? "porta em uso" : e.message));

const platforms = [
  { key: "twitch", enabled: !!config.twitch.channel, envName: config.twitch.botUsername, maxChars: 500, randomEveryMs: config.randomEveryMs, start: startTwitch },
  { key: "kick", enabled: !!config.kick.channel, envName: config.kick.botUsername, maxChars: 500, randomEveryMs: config.randomEveryMs, start: startKick },
  { key: "youtube", enabled: !!(config.youtube.channelId || config.youtube.videoId), envName: config.youtube.botName, maxChars: 200, randomEveryMs: config.randomEveryYoutubeMs, start: startYoutube },
];

const started = [];
for (const p of platforms) {
  if (!p.enabled) continue;
  const account = linkedAccount(p.key);
  if (!account) {
    console.warn(`[${p.key}] nenhuma conta secundária vinculada: abra http://localhost:${config.oauthPort}`);
    continue;
  }
  const botName = account.name || p.envName;
  console.log(`[${p.key}] publicando como ${account.display ?? botName}`);
  describeSender(p.key, { botName, maxChars: p.maxChars });
  started.push(p.start(makeHandler({ platform: p.key, botName, maxChars: p.maxChars, randomEveryMs: p.randomEveryMs })));
}

if (!started.length) {
  console.log("Nenhuma plataforma pronta. Preencha o canal no .env e vincule as contas no painel. O painel continua aberto.");
} else {
  const results = await Promise.allSettled(started);
  for (const r of results) if (r.status === "rejected") console.error("Erro ao iniciar:", r.reason?.message ?? r.reason);
  startTimers();
  console.log(`Bot rodando com ${config.claude.model}. Ctrl+C para parar.`);
}
