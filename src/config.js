import fs from "node:fs";

try {
  process.loadEnvFile(".env");
} catch {
  // sem .env: usa só as variáveis do ambiente
}

// Uma credencial vazia (ex.: "ANTHROPIC_API_KEY=" no .env) passaria na frente do login do `ant`
for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) {
  if (process.env[k] !== undefined && process.env[k].trim() === "") delete process.env[k];
}

const env = (k, def = "") => (process.env[k] ?? def).trim();
const list = (k, def = "") =>
  env(k, def)
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

function build() {
  return {
    claude: {
      model: env("CLAUDE_MODEL", "claude-haiku-5-5"),
      effort: env("CLAUDE_EFFORT", "low"),
      fallbacks: env("CLAUDE_FALLBACKS", ""),
    },
    persona: fs.existsSync("persona.txt") ? fs.readFileSync("persona.txt", "utf8").trim() : "",
    aliases: list("BOT_ALIASES"),
    ignoreUsers: list("IGNORE_USERS", "nightbot,streamelements,streamlabs,moobot,botrix"),
    userCooldownMs: Number(env("USER_COOLDOWN_SECONDS", "60")) * 1000,
    maxConcurrent: Number(env("MAX_CONCURRENT", "2")),
    maxPerMinute: Number(env("MAX_REPLIES_PER_MINUTE", "6")),
    maxPerDay: Number(env("MAX_REPLIES_PER_DAY", "300")),
    historySize: Number(env("HISTORY_SIZE", "15")),
    // interações espontâneas: a cada X minutos comenta uma mensagem sorteada (0 = desligado)
    randomEveryMs: Number(env("RANDOM_INTERVAL_MINUTES", "5")) * 60_000,
    // no YouTube cada mensagem enviada gasta 50 da cota diária, então o padrão é mais espaçado
    randomEveryYoutubeMs: Number(env("RANDOM_INTERVAL_YOUTUBE_MINUTES", "15")) * 60_000,
    oauthPort: Number(env("OAUTH_PORT", "3000")),

    twitch: {
      channel: env("TWITCH_CHANNEL").toLowerCase(),
      botUsername: env("TWITCH_BOT_USERNAME").toLowerCase(),
      clientId: env("TWITCH_CLIENT_ID"),
      clientSecret: env("TWITCH_CLIENT_SECRET"),
    },
    kick: {
      channel: env("KICK_CHANNEL").toLowerCase(),
      botUsername: env("KICK_BOT_USERNAME").toLowerCase(),
      clientId: env("KICK_CLIENT_ID"),
      clientSecret: env("KICK_CLIENT_SECRET"),
      broadcasterUserId: env("KICK_BROADCASTER_USER_ID"),
      webhookPort: Number(env("KICK_WEBHOOK_PORT", "3001")),
      ngrokDomain: env("NGROK_DOMAIN").replace(/^https?:\/\//, "").replace(/\/+$/, ""),
    },
    youtube: {
      channelId: env("YOUTUBE_CHANNEL_ID"),
      videoId: env("YOUTUBE_VIDEO_ID"),
      botName: env("YOUTUBE_BOT_NAME").replace(/^@/, "").toLowerCase(),
      clientId: env("YOUTUBE_CLIENT_ID"),
      clientSecret: env("YOUTUBE_CLIENT_SECRET"),
      minPollMs: Number(env("YOUTUBE_MIN_POLL_SECONDS", "10")) * 1000,
    },
  };
}

export const config = build();

/** Relê process.env e atualiza o objeto config no lugar (usado quando o painel salva o .env). */
export function reloadConfig() {
  Object.assign(config, build());
}

