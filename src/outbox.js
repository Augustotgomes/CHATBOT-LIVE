// Envio de mensagens soltas no chat (sem responder a ninguém), usado pelos timers.
// Cada plataforma registra aqui sua função de envio quando está conectada ao chat.
const senders = new Map(); // plataforma -> { say, maxChars, botName }

export function registerSender(platform, say) {
  const prev = senders.get(platform) ?? {};
  senders.set(platform, { ...prev, say });
}

export function unregisterSender(platform) {
  const prev = senders.get(platform);
  if (prev) senders.set(platform, { ...prev, say: null });
}

/** Dados do chat de cada plataforma (preenchidos pelo index.js ao ligar a plataforma). */
export function describeSender(platform, info) {
  senders.set(platform, { ...(senders.get(platform) ?? {}), ...info });
}

/** Devolve a função de envio da plataforma, ou null se ela não está conectada agora. */
export function senderFor(platform) {
  const s = senders.get(platform);
  return s?.say ? s : null;
}
