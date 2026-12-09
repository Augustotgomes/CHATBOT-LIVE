// Painel local: configurar o bot (.env) e vincular as contas secundárias que publicam no chat.
// Abre em http://localhost:<OAUTH_PORT> — só aceita acesso pelo próprio computador.
import http from "node:http";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { claudeLogout, claudeStatus, startClaudeLogin } from "./claudeauth.js";
import { publicValues, updateEnv } from "./envfile.js";
import { getSettings, saveSettings } from "./settings.js";
import { buildAuthorize, completeLogin, deleteToken, linkedAccount, providers, redirectUri } from "./oauth.js";

const pending = new Map(); // state -> { platform, verifier, createdAt }
const PENDING_TTL = 10 * 60_000;

/** Canal da live em cada plataforma, para avisar se a conta vinculada for a principal. */
function mainChannel(name) {
  if (name === "twitch") return { id: null, name: config.twitch.channel };
  if (name === "kick") return { id: config.kick.broadcasterUserId || null, name: config.kick.channel };
  return { id: config.youtube.channelId || null, name: null };
}

function status() {
  const platforms = Object.entries(providers).map(([key, p]) => {
    const { clientId, clientSecret } = p.creds();
    const account = linkedAccount(key);
    const main = mainChannel(key);
    const isMain =
      !!account &&
      ((main.name && account.name === main.name) || (main.id && String(account.id) === String(main.id)));
    return {
      key,
      label: p.label,
      configured: Boolean(clientId && clientSecret),
      devConsole: p.devConsole,
      liveChannel: main.name || main.id || null,
      account,
      isMain,
      fields: publicValues(key),
    };
  });
  return { redirectUri: redirectUri(), general: publicValues("geral"), platforms };
}

const send = (res, code, type, body) =>
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" }).end(body);
const json = (res, code, obj) => send(res, code, "application/json", JSON.stringify(obj));
const redirect = (res, to) => res.writeHead(302, { Location: to }).end();

function readJson(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("corpo grande demais"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(new Error("JSON inválido"));
      }
    });
  });
}

function handler(req, res) {
  const port = config.oauthPort;
  // Só atende pelo endereço local (bloqueia acesso pela rede e DNS rebinding)
  if (![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host)) {
    return send(res, 403, "text/plain; charset=utf-8", "Acesso permitido só por http://localhost");
  }
  // Ações que mudam algo só podem vir do próprio painel
  const sameOrigin = [`http://localhost:${port}`, `http://127.0.0.1:${port}`].includes(req.headers.origin ?? "");
  const url = new URL(req.url, `http://localhost:${port}`);
  const parts = url.pathname.split("/").filter(Boolean);

  if (req.method === "GET" && url.pathname === "/") {
    return send(res, 200, "text/html; charset=utf-8", PAGE);
  }

  if (req.method === "GET" && url.pathname === "/api/status") {
    return json(res, 200, status());
  }

  if (req.method === "GET" && url.pathname === "/api/claude") {
    claudeStatus().then((st) => json(res, 200, st));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/claude/login") {
    if (!sameOrigin) return json(res, 403, { error: "origem inválida" });
    startClaudeLogin()
      .then((loginUrl) => json(res, 200, { url: loginUrl }))
      .catch((e) => json(res, 500, { error: e.message }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/claude/logout") {
    if (!sameOrigin) return json(res, 403, { error: "origem inválida" });
    claudeLogout().then((ok) => json(res, 200, { ok }));
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/config") {
    if (!sameOrigin) return json(res, 403, { error: "origem inválida" });
    readJson(req)
      .then((body) => {
        const saved = updateEnv(body.values, body.clear);
        console.log(`[painel] .env atualizado (${saved} campo(s))`);
        json(res, 200, { saved });
      })
      .catch((e) => json(res, 400, { error: e.message }));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/settings") {
    return json(res, 200, getSettings());
  }

  if (req.method === "POST" && url.pathname === "/api/settings") {
    if (!sameOrigin) return json(res, 403, { error: "origem inválida" });
    readJson(req, 256 * 1024)
      .then((body) => {
        const saved = saveSettings(body);
        console.log(`[painel] ${saved.commands.length} comando(s) e ${saved.timers.length} timer(s) salvos`);
        json(res, 200, saved);
      })
      .catch((e) => json(res, 400, { error: e.message }));
    return;
  }

  if (req.method === "GET" && parts[0] === "vincular" && providers[parts[1]]) {
    const name = parts[1];
    const { clientId, clientSecret } = providers[name].creds();
    if (!clientId || !clientSecret) {
      return redirect(res, `/?erro=${encodeURIComponent(`Preencha o Client ID e o Client Secret de ${providers[name].label} em "Configurar".`)}`);
    }
    const { url: authUrl, state, verifier } = buildAuthorize(name);
    for (const [s, p] of pending) if (Date.now() - p.createdAt > PENDING_TTL) pending.delete(s);
    pending.set(state, { platform: name, verifier, createdAt: Date.now() });
    return redirect(res, authUrl);
  }

  if (req.method === "GET" && url.pathname === "/callback") {
    const state = url.searchParams.get("state");
    const p = pending.get(state);
    pending.delete(state);
    if (!p || Date.now() - p.createdAt > PENDING_TTL) {
      return redirect(res, `/?erro=${encodeURIComponent("Login expirado ou inválido. Tente de novo.")}`);
    }
    const err = url.searchParams.get("error_description") ?? url.searchParams.get("error");
    const code = url.searchParams.get("code");
    if (!code) return redirect(res, `/?erro=${encodeURIComponent(`Login cancelado: ${err ?? "sem código"}`)}`);

    completeLogin(p.platform, code, p.verifier)
      .then((acc) => {
        console.log(`[painel] ${providers[p.platform].label}: conta ${acc.display} vinculada`);
        redirect(res, `/?ok=${p.platform}`);
      })
      .catch((e) => {
        console.error(`[painel] falha ao vincular ${p.platform}:`, e.message);
        redirect(res, `/?erro=${encodeURIComponent(e.message.slice(0, 300))}`);
      });
    return;
  }

  if (req.method === "POST" && parts[0] === "desvincular" && providers[parts[1]]) {
    if (!sameOrigin) return send(res, 403, "text/plain", "origem inválida");
    deleteToken(parts[1]);
    console.log(`[painel] ${providers[parts[1]].label}: conta desvinculada`);
    return json(res, 200, {});
  }

  send(res, 404, "text/plain", "não encontrado");
}

export function startPanel() {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once("error", reject);
    server.listen(config.oauthPort, () => {
      console.log(`[painel] http://localhost:${config.oauthPort}`);
      resolve(server);
    });
  });
}

const PAGE = /* html */ `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Painel do bot</title>
<style>
  :root {
    --bg: #0f1115; --card: #171a21; --line: #262a33; --text: #e8eaef; --muted: #9aa1ad;
    --ok: #3ecf8e; --warn: #f5b942; --bad: #ff6b6b; --accent: #7c8cff; --field: #0f1218;
    color-scheme: dark;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); }
  main { max-width: 960px; margin: 0 auto; padding: 40px 20px 60px; }
  h1 { font-size: 26px; margin: 0 0 6px; }
  .sub { color: var(--muted); margin: 0 0 24px; }
  .tip { border: 1px solid var(--line); border-left: 3px solid var(--warn); background: #1b1d22; padding: 12px 16px; border-radius: 8px; margin-bottom: 24px; }
  .tip b { color: var(--warn); }
  .flash { padding: 12px 16px; border-radius: 8px; margin-bottom: 20px; }
  .flash.ok { background: rgba(62,207,142,.12); border: 1px solid rgba(62,207,142,.4); }
  .flash.err { background: rgba(255,107,107,.12); border: 1px solid rgba(255,107,107,.4); }
  h3 { font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 28px 0 12px; }
  .grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); align-items: start; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 20px; display: flex; flex-direction: column; gap: 14px; }
  .head { display: flex; align-items: center; gap: 10px; }
  .dot { width: 12px; height: 12px; border-radius: 50%; flex: none; background: var(--accent); }
  .twitch .dot { background: #9146ff; } .kick .dot { background: #53fc18; } .youtube .dot { background: #ff0033; }
  .head h2 { font-size: 18px; margin: 0; flex: 1; }
  .badge { font-size: 12px; padding: 2px 8px; border-radius: 99px; border: 1px solid var(--line); color: var(--muted); white-space: nowrap; }
  .badge.on { color: var(--ok); border-color: rgba(62,207,142,.4); }
  .acc { display: flex; align-items: center; gap: 12px; min-height: 48px; }
  .acc img, .acc .ph { width: 48px; height: 48px; border-radius: 50%; background: var(--line); object-fit: cover; flex: none; }
  .acc .name { font-weight: 600; }
  .acc .handle { color: var(--muted); font-size: 13px; }
  .empty { color: var(--muted); }
  .meta { color: var(--muted); font-size: 13px; }
  .warn { color: var(--bad); font-size: 13px; }
  .kickwarn { color: var(--warn); }
  .kickwarn:empty { display: none; }
  .btns { display: flex; gap: 8px; }
  .btn { flex: 1; text-align: center; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--text); font: inherit; cursor: pointer; text-decoration: none; }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #0b0d12; font-weight: 600; }
  .btn:hover { filter: brightness(1.1); }
  .btn[aria-disabled="true"] { opacity: .45; pointer-events: none; }
  details { border-top: 1px solid var(--line); padding-top: 12px; }
  summary { cursor: pointer; color: var(--accent); font-weight: 600; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary::before { content: "▸ "; } details[open] summary::before { content: "▾ "; }
  form { display: flex; flex-direction: column; gap: 12px; margin-top: 12px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--muted); }
  label .row { display: flex; justify-content: space-between; gap: 8px; }
  label .set { color: var(--ok); }
  input { background: var(--field); border: 1px solid var(--line); color: var(--text); border-radius: 6px; padding: 8px 10px; font: 14px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  input:focus { outline: 2px solid var(--accent); outline-offset: -1px; border-color: transparent; }
  .hint { font-size: 12px; color: var(--muted); }
  .redir { font-size: 12px; color: var(--muted); background: var(--field); border: 1px dashed var(--line); border-radius: 6px; padding: 8px 10px; }
  .saved { font-size: 13px; color: var(--ok); min-height: 1em; }
  .saved.err { color: var(--bad); }
  code { background: #0b0d12; padding: 1px 6px; border-radius: 4px; font-size: 13px; }
  a { color: var(--accent); }
  input[type="checkbox"] { padding: 0; width: 16px; height: 16px; accent-color: var(--accent); margin: 0; }
  textarea { background: var(--field); border: 1px solid var(--line); color: var(--text); border-radius: 6px; padding: 8px 10px; font: 14px/1.4 system-ui, sans-serif; resize: vertical; width: 100%; }
  textarea:focus { outline: 2px solid var(--accent); outline-offset: -1px; border-color: transparent; }
  .list { display: flex; flex-direction: column; gap: 12px; }
  .item { border: 1px solid var(--line); border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 10px; background: #13161c; }
  .item.off { opacity: .6; }
  .itemrow { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; }
  .itemrow .grow { flex: 1; }
  .cmdname { display: flex; align-items: center; gap: 2px; font: 600 15px ui-monospace, monospace; color: var(--accent); }
  .cmdname input { width: 180px; }
  .chk { flex-direction: row; align-items: center; gap: 6px; color: var(--text); cursor: pointer; font-size: 13px; }
  .chk .dot { width: 8px; height: 8px; }
  .inline { flex-direction: row; align-items: center; gap: 6px; font-size: 13px; }
  .inline input { width: 72px; }
  .plats { display: flex; gap: 14px; }
  .btn.small { flex: none; padding: 6px 10px; font-size: 13px; }
  .btn.danger { color: var(--bad); }
  .bar { display: flex; align-items: center; gap: 12px; }
  .bar .btn { flex: none; }
  .bar .saved { flex: 1; }
  footer { margin-top: 28px; color: var(--muted); font-size: 13px; }
</style>
</head>
<body>
<main>
  <h1>Painel do bot</h1>
  <p class="sub">Configure o bot e vincule as contas secundárias que vão publicar as respostas no chat da live.</p>
  <div class="tip"><b>Importante:</b> o login usa a conta que estiver aberta no navegador. Abra este painel numa <b>janela anônima</b> (Ctrl+Shift+N) e, ao vincular, entre com a <b>conta secundária</b>, não com a conta da live.</div>
  <div id="flash"></div>

  <h3>Geral</h3>
  <div class="grid"><section class="card" id="general"></section></div>

  <h3>Plataformas</h3>
  <div class="grid" id="grid"></div>

  <h3>Comandos</h3>
  <section class="card" id="commands">
    <div class="meta">Quem digitar <code>!nome</code> no chat recebe a mensagem pronta (sem usar o Claude). Use <code>{user}</code> para colocar o nome de quem chamou. Comandos não seguem a espera nem os limites das respostas do Claude. A espera do comando começa em 0 (sem espera); aumente se quiser evitar repetições seguidas.</div>
    <div class="list" data-list="commands"></div>
    <div class="bar"><button class="btn small" type="button" data-add="commands">+ Adicionar comando</button><div class="saved" data-out="commands"></div><button class="btn primary small" type="button" data-save="commands">Salvar comandos</button></div>
  </section>

  <h3>Timers</h3>
  <section class="card" id="timers">
    <div class="meta">Mensagens que o bot envia sozinho a cada X minutos nos chats escolhidos. A contagem começa quando o bot conecta ao chat. No YouTube, cada mensagem gasta 50 da cota diária de 10.000.</div>
    <div class="list" data-list="timers"></div>
    <div class="bar"><button class="btn small" type="button" data-add="timers">+ Adicionar timer</button><div class="saved" data-out="timers"></div><button class="btn primary small" type="button" data-save="timers">Salvar timers</button></div>
  </section>

  <footer>Os dados ficam só neste computador, nos arquivos <code>.env</code> e <code>bot-settings.json</code>. Comandos e timers valem na hora. Para o resto, se o bot já estiver rodando, reinicie-o (<code>npm start</code>) depois de mudar algo.</footer>
</main>
<script>
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
let data = null;
const openForms = new Set();

function flash(kind, msg) {
  document.getElementById("flash").innerHTML = msg ? '<div class="flash ' + kind + '">' + esc(msg) + "</div>" : "";
}

function formHtml(group, fields, extra) {
  return '<form data-group="' + group + '">' + (extra || "") +
    fields.map((f) =>
      '<label><span class="row"><span>' + esc(f.label) + '</span>' + (f.secret && f.isSet ? '<span class="set">✓ definido</span>' : "") + '</span>' +
      '<input name="' + f.key + '" ' + (f.secret ? 'type="password" autocomplete="new-password" placeholder="' + (f.isSet ? "deixe vazio para manter" : "") + '"' : 'type="text" value="' + esc(f.value) + '"') + ' spellcheck="false">' +
      (f.hint ? '<span class="hint">' + esc(f.hint) + "</span>" : "") + "</label>"
    ).join("") +
    '<div class="btns"><button class="btn primary" type="submit">Salvar</button></div><div class="saved"></div></form>';
}

function details(id, title, inner) {
  return '<details data-id="' + id + '"' + (openForms.has(id) ? " open" : "") + "><summary>" + title + "</summary>" + inner + "</details>";
}

let claude = null;
let claudePoll = null;

function generalCard(fields) {
  const c = claude || {};
  const on = c.loggedIn;
  let body = "";
  if (!claude) body = '<div class="meta">Verificando…</div>';
  else if (on) body = '<div class="acc"><div><div class="name">Conectado</div><div class="handle">' + esc(c.source || "") + "</div></div></div>";
  else body = '<div class="acc empty">Não conectado</div>';

  const notes = [];
  if (c.login && c.login.state === "waiting") notes.push('<div class="meta">Aguardando você concluir o login na aba que abriu…</div>');
  if (c.login && c.login.state === "error") notes.push('<div class="warn">' + esc(c.login.error) + "</div>");
  if (c.apiKeyOverrides && c.profileLoggedIn) notes.push('<div class="meta">A <b>chave de API</b> do .env tem prioridade sobre o login. Para usar o login, remova a chave.</div>');
  notes.push('<div class="meta">Use uma conta do <b>Claude Console</b> (platform.claude.com), com créditos. A assinatura do claude.ai não vale para o bot.</div>');

  const btns = [];
  if (c.antInstalled !== false) btns.push('<button class="btn primary" type="button" data-claude="login">' + (c.profileLoggedIn ? "Entrar de novo" : "Entrar com o Claude") + "</button>");
  if (c.profileLoggedIn) btns.push('<button class="btn" type="button" data-claude="logout">Sair</button>');
  if (c.apiKeyOverrides) btns.push('<button class="btn" type="button" data-claude="clearkey">Remover chave</button>');

  return '<div class="head"><span class="dot"></span><h2>Claude</h2><span class="badge ' + (on ? "on" : "") + '">' + (on ? "conectado" : "pendente") + "</span></div>" +
    body + notes.join("") + '<div class="btns">' + btns.join("") + "</div>" +
    details("geral", "Chave de API e apelidos", formHtml("geral", fields));
}

async function loadClaude() {
  claude = await fetch("/api/claude").then((r) => r.json());
  document.getElementById("general").innerHTML = generalCard(data.general);
  if (claude.login && claude.login.state === "waiting") {
    if (!claudePoll) claudePoll = setInterval(loadClaude, 2000);
  } else if (claudePoll) {
    clearInterval(claudePoll);
    claudePoll = null;
    if (claude.login.state === "ok") flash("ok", "Claude conectado.");
  }
}

function card(p) {
  const acc = p.account;
  const accHtml = acc
    ? '<div class="acc">' + (acc.picture ? '<img src="' + esc(acc.picture) + '" alt="">' : '<div class="ph"></div>') +
      '<div><div class="name">' + esc(acc.display || acc.name) + '</div><div class="handle">@' + esc(acc.name) + "</div></div></div>"
    : '<div class="acc empty">Nenhuma conta vinculada</div>';
  const notes = [];
  if (!p.configured) notes.push('<div class="meta">Preencha o Client ID e o Client Secret em <b>Configurar</b> para liberar o login.</div>');
  if (p.liveChannel) notes.push('<div class="meta">Live: ' + esc(p.liveChannel) + "</div>");
  if (p.isMain) notes.push('<div class="warn">Atenção: esta é a conta da live, não a secundária. Desvincule e entre com a conta do bot.</div>');
  const redir = '<div class="redir">Crie o app em <a href="' + esc(p.devConsole) + '" target="_blank" rel="noopener">' + esc(new URL(p.devConsole).host) + '</a> com o redirect:<br><code>' + esc(data.redirectUri) + "</code></div>";
  return '<section class="card ' + p.key + '">' +
    '<div class="head"><span class="dot"></span><h2>' + esc(p.label) + '</h2><span class="badge ' + (acc ? "on" : "") + '">' + (acc ? "vinculada" : "pendente") + "</span></div>" +
    accHtml + notes.join("") +
    '<div class="btns">' +
      '<a class="btn primary" href="/vincular/' + p.key + '" aria-disabled="' + !p.configured + '">' + (acc ? "Trocar conta" : "Vincular conta") + "</a>" +
      (acc ? '<button class="btn" type="button" data-unlink="' + p.key + '">Desvincular</button>' : "") +
    "</div>" +
    details(p.key, "Configurar", formHtml(p.key, p.fields, redir)) +
    "</section>";
}

async function load() {
  document.querySelectorAll("details[data-id]").forEach((d) => (d.open ? openForms.add(d.dataset.id) : openForms.delete(d.dataset.id)));
  data = await fetch("/api/status").then((r) => r.json());
  document.getElementById("general").innerHTML = generalCard(data.general);
  document.getElementById("grid").innerHTML = data.platforms.map(card).join("");
  loadClaude();
}

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const values = {};
  for (const input of form.querySelectorAll("input")) values[input.name] = input.value;
  const out = form.querySelector(".saved");
  const res = await fetch("/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) { out.className = "saved err"; out.textContent = body.error || "Erro ao salvar"; return; }
  await load();
  const again = document.querySelector('form[data-group="' + form.dataset.group + '"] .saved');
  if (again) again.textContent = "Salvo ✓";
});

document.addEventListener("click", async (e) => {
  const action = e.target.dataset?.claude;
  if (action === "login") {
    const win = window.open("about:blank", "_blank"); // abre já no clique para não ser bloqueado
    const r = await fetch("/api/claude/login", { method: "POST" });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { win && win.close(); flash("err", "Não consegui iniciar o login: " + (body.error || r.status)); return; }
    if (win) win.location = body.url; else location.href = body.url;
    loadClaude();
    return;
  }
  if (action === "logout") {
    if (!confirm("Sair da conta do Claude neste computador?")) return;
    await fetch("/api/claude/logout", { method: "POST" });
    loadClaude();
    return;
  }
  if (action === "clearkey") {
    if (!confirm("Remover a chave de API do .env?")) return;
    await fetch("/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: {}, clear: ["ANTHROPIC_API_KEY"] }) });
    load();
    return;
  }
  const key = e.target.dataset?.unlink;
  if (!key || !confirm("Desvincular esta conta? O bot para de publicar nessa plataforma.")) return;
  await fetch("/desvincular/" + key, { method: "POST" });
  load();
});

// ───────── comandos e timers ─────────
const PLATS = [["twitch", "Twitch"], ["kick", "Kick"], ["youtube", "YouTube"]];
let settings = { commands: [], timers: [] };
let saved = { commands: "[]", timers: "[]" };

function boxes(kind, i, field, checked, label, cls) {
  return '<label class="chk' + (cls ? " " + cls : "") + '"><input type="checkbox" data-kind="' + kind + '" data-i="' + i + '" data-field="' + field + '"' +
    (checked ? " checked" : "") + ">" + (cls ? '<span class="dot"></span>' : "") + label + "</label>";
}

function platBoxes(kind, i, selected) {
  return '<div class="plats">' + PLATS.map(([k, l]) => boxes(kind, i, "plat:" + k, selected.includes(k), l, k)).join("") + "</div>";
}

function attr(kind, i, field) {
  return ' data-kind="' + kind + '" data-i="' + i + '" data-field="' + field + '"';
}

// A Kick recusa mensagens com mais de 10 sinais (tudo que não é letra, número ou espaço).
// O bot corta os sinais para a mensagem passar, mas links e @ ficam quebrados.
const KICK_MAX_SPECIAL = 10;
function kickWarnText(item, field) {
  if (!item.platforms.includes("kick")) return "";
  const text = String(item[field] || "").replace(/\\{user\\}/gi, "");
  const specials = [...text].filter((ch) => !/[\\p{L}\\p{N}\\s]/u.test(ch));
  if (specials.length <= KICK_MAX_SPECIAL) return "";
  return "⚠ Kick: " + specials.length + " sinais (limite " + KICK_MAX_SPECIAL + "): " + [...new Set(specials)].join(" ") +
    ". Na Kick o bot vai cortar sinais e links e @ podem sair quebrados. Tire " + (specials.length - KICK_MAX_SPECIAL) +
    " sinal(is) ou desmarque a Kick e crie uma versão só para ela.";
}

function kickWarn(item, field) {
  return '<div class="warn kickwarn" data-kickfield="' + field + '">' + esc(kickWarnText(item, field)) + "</div>";
}

function commandItem(c, i) {
  return '<div class="item' + (c.enabled ? "" : " off") + '">' +
    '<div class="itemrow"><div class="cmdname grow"><span>!</span><input type="text"' + attr("commands", i, "name") + ' value="' + esc(c.name) + '" placeholder="discord" spellcheck="false" maxlength="30"></div>' +
    boxes("commands", i, "enabled", c.enabled, "Ativo") +
    '<button class="btn small danger" type="button" data-remove="commands" data-i="' + i + '">Remover</button></div>' +
    '<textarea rows="2" maxlength="500"' + attr("commands", i, "response") + ' placeholder="Ex.: Entra no Discord da live: discord.gg/...">' + esc(c.response) + "</textarea>" + kickWarn(c, "response") +
    '<div class="itemrow">' + platBoxes("commands", i, c.platforms) +
    '<span class="grow"></span><label class="inline">Espera <input type="number" min="0" max="3600"' + attr("commands", i, "cooldownSeconds") + ' value="' + esc(c.cooldownSeconds) + '"> s</label></div>' +
    "</div>";
}

function timerItem(t, i) {
  return '<div class="item' + (t.enabled ? "" : " off") + '">' +
    '<textarea rows="2" maxlength="500"' + attr("timers", i, "message") + ' placeholder="Ex.: Curtiu a live? Segue o canal e ativa o sininho!">' + esc(t.message) + "</textarea>" + kickWarn(t, "message") +
    '<div class="itemrow"><label class="inline">A cada <input type="number" min="1" max="1440"' + attr("timers", i, "intervalMinutes") + ' value="' + esc(t.intervalMinutes) + '"> min</label>' +
    platBoxes("timers", i, t.platforms) + '<span class="grow"></span>' +
    boxes("timers", i, "onlyWhenLive", t.onlyWhenLive, "Só com a live no ar") +
    boxes("timers", i, "enabled", t.enabled, "Ativo") +
    '<button class="btn small danger" type="button" data-remove="timers" data-i="' + i + '">Remover</button></div>' +
    "</div>";
}

function renderList(kind) {
  const items = settings[kind];
  const el = document.querySelector('[data-list="' + kind + '"]');
  el.innerHTML = items.length
    ? items.map(kind === "commands" ? commandItem : timerItem).join("")
    : '<div class="empty">' + (kind === "commands" ? "Nenhum comando ainda." : "Nenhum timer ainda.") + "</div>";
  markDirty(kind);
}

function markDirty(kind) {
  const out = document.querySelector('[data-out="' + kind + '"]');
  if (JSON.stringify(settings[kind]) !== saved[kind]) { out.className = "saved err"; out.textContent = "Alterações não salvas"; }
  else if (out.textContent === "Alterações não salvas") out.textContent = "";
}

function applySaved(body) {
  settings = body;
  saved = { commands: JSON.stringify(body.commands), timers: JSON.stringify(body.timers) };
  renderList("commands");
  renderList("timers");
}

async function loadSettings() {
  applySaved(await fetch("/api/settings").then((r) => r.json()));
}

function onField(e) {
  const el = e.target;
  const kind = el.dataset?.kind;
  if (!kind) return;
  const item = settings[kind][Number(el.dataset.i)];
  const field = el.dataset.field;
  if (field.startsWith("plat:")) {
    const p = field.slice(5);
    item.platforms = el.checked ? [...new Set([...item.platforms, p])] : item.platforms.filter((x) => x !== p);
    item.platforms.sort((a, b) => PLATS.findIndex((x) => x[0] === a) - PLATS.findIndex((x) => x[0] === b));
  } else if (el.type === "checkbox") {
    item[field] = el.checked;
    el.closest(".item").classList.toggle("off", field === "enabled" && !el.checked);
  } else if (el.type === "number") {
    item[field] = el.value === "" ? "" : Number(el.value);
  } else {
    item[field] = el.value;
  }
  const warn = el.closest(".item")?.querySelector(".kickwarn");
  if (warn) warn.textContent = kickWarnText(item, warn.dataset.kickfield);
  markDirty(kind);
}
document.addEventListener("input", onField);
document.addEventListener("change", onField);

document.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-add],[data-remove],[data-save]");
  if (!t) return;
  if (t.dataset.add === "commands") {
    settings.commands.push({ name: "", response: "", platforms: PLATS.map((p) => p[0]), cooldownSeconds: 0, enabled: true });
    renderList("commands");
    const inputs = document.querySelectorAll('[data-list="commands"] input[data-field="name"]');
    inputs[inputs.length - 1]?.focus();
  } else if (t.dataset.add === "timers") {
    settings.timers.push({ message: "", intervalMinutes: 15, platforms: ["twitch", "kick"], onlyWhenLive: true, enabled: true });
    renderList("timers");
    const areas = document.querySelectorAll('[data-list="timers"] textarea');
    areas[areas.length - 1]?.focus();
  } else if (t.dataset.remove) {
    if (!confirm(t.dataset.remove === "commands" ? "Remover este comando?" : "Remover este timer?")) return;
    settings[t.dataset.remove].splice(Number(t.dataset.i), 1);
    renderList(t.dataset.remove);
  } else if (t.dataset.save) {
    const kind = t.dataset.save;
    const out = document.querySelector('[data-out="' + kind + '"]');
    // salva só esta seção; a outra vai como estava da última vez que foi salva
    const body = { commands: JSON.parse(saved.commands), timers: JSON.parse(saved.timers) };
    body[kind] = settings[kind];
    const r = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const res = await r.json().catch(() => ({}));
    if (!r.ok) { out.className = "saved err"; out.textContent = res.error || "Erro ao salvar"; return; }
    const other = kind === "commands" ? "timers" : "commands";
    const keepOther = settings[other];
    applySaved(res);
    settings[other] = keepOther; // não perde o que ainda não foi salvo na outra seção
    renderList(other);
    out.className = "saved";
    out.textContent = "Salvo ✓ (já vale no chat)";
  }
});

const q = new URLSearchParams(location.search);
if (q.get("ok")) flash("ok", "Conta vinculada com sucesso.");
if (q.get("erro")) flash("err", q.get("erro"));
if (q.size) history.replaceState(null, "", "/");
load();
loadSettings();
</script>
</body>
</html>`;

// `npm run painel`: abre só o painel
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startPanel().catch((e) => {
    console.error(e.code === "EADDRINUSE" ? `Porta ${config.oauthPort} em uso (o bot já está rodando?)` : e);
    process.exit(1);
  });
}
