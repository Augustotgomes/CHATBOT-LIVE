import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

// Definição OAuth de cada plataforma (usada pelo painel de contas e pela renovação de tokens)
export const providers = {
  twitch: {
    label: "Twitch",
    authorizeUrl: "https://id.twitch.tv/oauth2/authorize",
    tokenUrl: "https://id.twitch.tv/oauth2/token",
    scopes: ["chat:read", "chat:edit"],
    pkce: false,
    extraParams: { force_verify: "true" }, // sempre pede login, para escolher a conta secundária
    creds: () => config.twitch,
    envPrefix: "TWITCH",
    devConsole: "https://dev.twitch.tv/console/apps",
  },
  kick: {
    label: "Kick",
    authorizeUrl: "https://id.kick.com/oauth/authorize",
    tokenUrl: "https://id.kick.com/oauth/token",
    scopes: ["user:read", "channel:read", "chat:write", "events:subscribe"],
    pkce: true,
    extraParams: {},
    creds: () => config.kick,
    envPrefix: "KICK",
    devConsole: "https://kick.com/settings/developer",
  },
  youtube: {
    label: "YouTube",
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: ["https://www.googleapis.com/auth/youtube.force-ssl"],
    pkce: true,
    extraParams: { access_type: "offline", prompt: "consent select_account" },
    creds: () => config.youtube,
    envPrefix: "YOUTUBE",
    devConsole: "https://console.cloud.google.com/apis/credentials",
  },
};

export const redirectUri = () => `http://localhost:${config.oauthPort}/callback`;

// ───────── armazenamento ─────────
const TOKENS_DIR = "tokens";
const tokenFile = (name) => path.join(TOKENS_DIR, `${name}.json`);

export function hasToken(name) {
  return fs.existsSync(tokenFile(name));
}

export function loadToken(name) {
  if (!hasToken(name)) {
    throw new Error(`Conta de ${name} não vinculada. Abra o painel (npm run painel) e vincule a conta secundária.`);
  }
  return JSON.parse(fs.readFileSync(tokenFile(name), "utf8"));
}

export function saveToken(name, data) {
  fs.mkdirSync(TOKENS_DIR, { recursive: true });
  const previous = hasToken(name) ? loadToken(name) : {};
  // preserva os dados da conta vinculada quando só o token é renovado
  const merged = { account: previous.account, ...data };
  fs.writeFileSync(tokenFile(name), JSON.stringify(merged, null, 2), { mode: 0o600 });
}

export function deleteToken(name) {
  if (hasToken(name)) fs.rmSync(tokenFile(name));
}

/** Conta secundária vinculada ({ id, name, display, picture }) ou null. */
export function linkedAccount(name) {
  try {
    return loadToken(name).account ?? null;
  } catch {
    return null;
  }
}

/** Converte a resposta do endpoint de token para o formato salvo em disco. */
export function toStored(res, previous = {}) {
  return {
    access_token: res.access_token,
    refresh_token: res.refresh_token ?? previous.refresh_token,
    expires_at: Date.now() + (Number(res.expires_in) || 3600) * 1000,
    scope: res.scope ?? previous.scope,
  };
}

export async function postForm(url, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`OAuth ${url} falhou (${res.status}): ${JSON.stringify(body)}`);
  return body;
}

// ───────── fluxo de login ─────────
/** Monta a URL de login. Devolve { url, state, verifier }. */
export function buildAuthorize(name) {
  const prov = providers[name];
  const state = crypto.randomBytes(16).toString("hex");
  const verifier = crypto.randomBytes(48).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const url = new URL(prov.authorizeUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: prov.creds().clientId,
    redirect_uri: redirectUri(),
    scope: prov.scopes.join(" "),
    state,
    ...(prov.pkce ? { code_challenge: challenge, code_challenge_method: "S256" } : {}),
    ...prov.extraParams,
  }).toString();
  return { url: url.toString(), state, verifier };
}

/** Troca o código pelo token, descobre qual conta logou e salva tudo. Devolve a conta. */
export async function completeLogin(name, code, verifier) {
  const prov = providers[name];
  const { clientId, clientSecret } = prov.creds();
  const res = await postForm(prov.tokenUrl, {
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri(),
    ...(prov.pkce ? { code_verifier: verifier } : {}),
  });
  if (!res.refresh_token) throw new Error("A plataforma não devolveu refresh_token; tente vincular de novo.");
  const account = await fetchIdentity(name, res.access_token);
  deleteToken(name);
  saveToken(name, { ...toStored(res), account });
  return account;
}

async function getJson(url, headers) {
  const res = await fetch(url, { headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${url} ${res.status}: ${JSON.stringify(body)}`);
  return body;
}

/** Descobre a conta dona do token. */
export async function fetchIdentity(name, token) {
  if (name === "twitch") {
    const v = await getJson("https://id.twitch.tv/oauth2/validate", { Authorization: `OAuth ${token}` });
    let picture = null;
    let display = v.login;
    try {
      const u = await getJson(`https://api.twitch.tv/helix/users?id=${v.user_id}`, {
        Authorization: `Bearer ${token}`,
        "Client-Id": config.twitch.clientId,
      });
      picture = u.data?.[0]?.profile_image_url ?? null;
      display = u.data?.[0]?.display_name ?? display;
    } catch {
      // foto é opcional
    }
    return { id: v.user_id, name: v.login.toLowerCase(), display, picture };
  }
  if (name === "kick") {
    const u = await getJson("https://api.kick.com/public/v1/users", { Authorization: `Bearer ${token}` });
    const me = u.data?.[0] ?? {};
    return { id: String(me.user_id ?? ""), name: String(me.name ?? "").toLowerCase(), display: me.name, picture: me.profile_picture ?? null };
  }
  if (name === "youtube") {
    const c = await getJson("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      Authorization: `Bearer ${token}`,
    });
    const ch = c.items?.[0];
    if (!ch) throw new Error("Essa conta Google não tem canal no YouTube. Crie o canal da conta secundária primeiro.");
    const handle = (ch.snippet.customUrl ?? "").replace(/^@/, "").toLowerCase();
    return { id: ch.id, name: handle || ch.snippet.title.toLowerCase(), display: ch.snippet.title, picture: ch.snippet.thumbnails?.default?.url ?? null };
  }
  throw new Error(`plataforma desconhecida: ${name}`);
}

// ───────── token de app (client credentials, sem conta de usuário) ─────────
const appTokens = new Map();

/** Token do próprio app (Twitch/Kick), usado para ler dados públicos e gerenciar inscrições. */
export async function getAppToken(name) {
  const cached = appTokens.get(name);
  if (cached && Date.now() < cached.expiresAt - 60_000) return cached.value;
  const prov = providers[name];
  const { clientId, clientSecret } = prov.creds();
  const res = await postForm(prov.tokenUrl, {
    grant_type: "client_credentials",
    client_id: clientId,
    client_secret: clientSecret,
  });
  appTokens.set(name, { value: res.access_token, expiresAt: Date.now() + (res.expires_in ?? 3600) * 1000 });
  return res.access_token;
}

// ───────── renovação ─────────
const refreshing = new Map();

/** Devolve um access token válido, renovando com o refresh token quando estiver perto de expirar. */
export async function getAccessToken(name) {
  const current = loadToken(name);
  if (Date.now() < current.expires_at - 60_000) return current.access_token;

  if (!refreshing.has(name)) {
    const p = (async () => {
      const prov = providers[name];
      const { clientId, clientSecret } = prov.creds();
      const res = await postForm(prov.tokenUrl, {
        grant_type: "refresh_token",
        refresh_token: current.refresh_token,
        client_id: clientId,
        client_secret: clientSecret,
      });
      const stored = toStored(res, current);
      saveToken(name, stored);
      return stored.access_token;
    })().finally(() => refreshing.delete(name));
    refreshing.set(name, p);
  }
  return refreshing.get(name);
}
