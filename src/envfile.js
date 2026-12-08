import fs from "node:fs";
import { reloadConfig } from "./config.js";

const ENV_PATH = ".env";
const SAFE = /^[A-Za-z0-9_.:/@,+=-]*$/;

/** Campos que o painel pode editar, agrupados por cartão. secret = nunca é enviado de volta à página. */
export const FIELDS = {
  geral: [
    { key: "ANTHROPIC_API_KEY", label: "Chave de API do Claude", secret: true, hint: "Gere em platform.claude.com, ou deixe vazio se usar `ant auth login`" },
    { key: "BOT_ALIASES", label: "Outros @ que chamam o bot", hint: "Além do @ da conta vinculada. Separados por vírgula, sem @ (ex.: bokinha,bot)" },
    { key: "USER_COOLDOWN_SECONDS", label: "Espera por pessoa (segundos)", hint: "Padrão 60: cada pessoa só pergunta de novo depois disso" },
    { key: "MAX_REPLIES_PER_MINUTE", label: "Máximo de respostas por minuto", hint: "Padrão 6, somando todas as plataformas" },
    { key: "RANDOM_INTERVAL_MINUTES", label: "Interação espontânea a cada (min)", hint: "Twitch e Kick. Comenta uma mensagem sorteada quando o chat está movimentado. 0 desliga" },
    { key: "RANDOM_INTERVAL_YOUTUBE_MINUTES", label: "Interação espontânea no YouTube a cada (min)", hint: "Padrão 15 para poupar a cota do YouTube. 0 desliga" },
    { key: "MAX_REPLIES_PER_DAY", label: "Máximo de respostas por dia", hint: "Padrão 300 (cerca de US$ 0,10 por dia no Haiku)" },
  ],
  twitch: [
    { key: "TWITCH_CHANNEL", label: "Seu canal (da live)", hint: "Nome do canal, sem #" },
    { key: "TWITCH_CLIENT_ID", label: "Client ID" },
    { key: "TWITCH_CLIENT_SECRET", label: "Client Secret", secret: true },
  ],
  kick: [
    { key: "KICK_CHANNEL", label: "Seu canal (da live)", hint: "O que vem depois de kick.com/" },
    { key: "KICK_CLIENT_ID", label: "Client ID" },
    { key: "KICK_CLIENT_SECRET", label: "Client Secret", secret: true },
    { key: "NGROK_AUTHTOKEN", label: "Authtoken do ngrok", secret: true, hint: "dashboard.ngrok.com → Your Authtoken" },
    { key: "NGROK_DOMAIN", label: "Domínio fixo do ngrok", hint: "Ex.: nome-aleatorio.ngrok-free.dev (passo 3 do ngrok, com ou sem https://)" },
  ],
  youtube: [
    { key: "YOUTUBE_CHANNEL_ID", label: "ID do seu canal (da live)", hint: "Começa com UC — youtube.com/account_advanced" },
    { key: "YOUTUBE_VIDEO_ID", label: "ID do vídeo da live (opcional)", hint: "Economiza cota; deixe vazio para achar a live sozinho" },
    { key: "YOUTUBE_CLIENT_ID", label: "Client ID" },
    { key: "YOUTUBE_CLIENT_SECRET", label: "Client Secret", secret: true },
  ],
};

const ALL = new Map(Object.values(FIELDS).flat().map((f) => [f.key, f]));

/** Valores atuais para mostrar na página (segredos só dizem se estão definidos). */
export function publicValues(group) {
  return FIELDS[group].map((f) => {
    const v = process.env[f.key] ?? "";
    return f.secret ? { ...f, value: "", isSet: v !== "" } : { ...f, value: v, isSet: v !== "" };
  });
}

function formatLine(key, value) {
  return SAFE.test(value) ? `${key}=${value}` : `${key}="${value}"`;
}

/**
 * Atualiza o .env com os valores recebidos.
 * - Segredo vazio = mantém o atual (a página nunca recebe o valor). Use clear: [chave] para apagar.
 * - Mantém comentários e as outras linhas como estão.
 */
export function updateEnv(values, clear = []) {
  const changes = new Map();
  for (const [key, raw] of Object.entries(values ?? {})) {
    const field = ALL.get(key);
    if (!field) throw new Error(`campo desconhecido: ${key}`);
    const value = String(raw ?? "").trim();
    if (/["\r\n\\]/.test(value)) throw new Error(`${field.label}: não use aspas, barras invertidas nem quebras de linha`);
    if (value.length > 500) throw new Error(`${field.label}: valor grande demais`);
    if (field.secret && value === "") continue;
    changes.set(key, value);
  }
  for (const key of clear) {
    if (ALL.get(key)?.secret) changes.set(key, "");
  }
  if (!changes.size) return 0;

  const lines = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, "utf8").split("\n") : [];
  const pending = new Map(changes);
  const out = lines.map((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (m && pending.has(m[1])) {
      const v = pending.get(m[1]);
      pending.delete(m[1]);
      return formatLine(m[1], v);
    }
    return line;
  });
  if (pending.size) {
    if (out.length && out[out.length - 1] !== "") out.push("");
    for (const [k, v] of pending) out.push(formatLine(k, v));
    out.push("");
  }
  fs.writeFileSync(ENV_PATH, out.join("\n"), { mode: 0o600 });

  for (const [k, v] of changes) {
    if (v === "") delete process.env[k];
    else process.env[k] = v;
  }
  reloadConfig();
  return changes.size;
}
