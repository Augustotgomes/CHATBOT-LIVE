import { RefreshingAuthProvider } from "@twurple/auth";
import { ChatClient } from "@twurple/chat";
import { config } from "../config.js";
import { loadToken, saveToken } from "../oauth.js";
import { registerSender, unregisterSender } from "../outbox.js";

export async function startTwitch(onMessage) {
  const { clientId, clientSecret, channel } = config.twitch;
  const stored = loadToken("twitch");

  const authProvider = new RefreshingAuthProvider({ clientId, clientSecret });
  authProvider.onRefresh((_userId, t) => {
    saveToken("twitch", {
      access_token: t.accessToken,
      refresh_token: t.refreshToken,
      expires_at: t.obtainmentTimestamp + (t.expiresIn ?? 0) * 1000,
      scope: t.scope,
    });
  });
  await authProvider.addUserForToken(
    {
      accessToken: stored.access_token,
      refreshToken: stored.refresh_token,
      scope: Array.isArray(stored.scope) ? stored.scope : String(stored.scope ?? "").split(" "),
      expiresIn: 0, // força renovar na primeira conexão
      obtainmentTimestamp: 0,
    },
    ["chat"],
  );

  const chat = new ChatClient({ authProvider, channels: [channel] });

  chat.onMessage((ch, _user, text, msg) => {
    onMessage({
      user: msg.userInfo.displayName,
      text,
      reply: (out) => chat.say(ch, out, { replyTo: msg }),
    });
  });
  chat.onConnect(() => {
    console.log(`[twitch] conectado em #${channel}`);
    registerSender("twitch", (out) => chat.say(channel, out));
  });
  chat.onDisconnect((manually, reason) => {
    unregisterSender("twitch");
    if (!manually) console.warn("[twitch] desconectado, reconectando…", reason?.message ?? "");
  });

  await chat.connect();
}
