# Bot de chat com Claude (Twitch, Kick e YouTube)

O bot lê o chat das três plataformas e responde com o Claude sempre que alguém marca a conta secundária com @ (ex.: `@BOKINHAsp`). Ele usa as últimas mensagens do chat e o título/jogo da live como contexto. A cada 5 minutos, se o chat estiver movimentado, ele também comenta por conta própria uma mensagem sorteada (no YouTube, a cada 15 min para poupar a cota).

## 1. Pré-requisitos

```bash
# Node 22+ (no WSL)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.zshrc
nvm install 22

npm install
cp .env.example .env
```

**Credencial do Claude:** rode `ant auth login` (login pelo navegador numa conta do Claude Console) **ou** coloque `ANTHROPIC_API_KEY` no `.env` (gere a chave em https://platform.claude.com).

Para mudar a personalidade do bot, edite o arquivo `persona.txt`.

## 2. Configurar cada plataforma

Os dados abaixo (Client ID, Client Secret, canal, chave do Claude, ngrok) podem ser preenchidos **pelo painel**, em **Configurar** em cada cartão. O painel grava tudo no `.env`, então não precisa editar o arquivo à mão.

Em todas as plataformas, cadastre o redirect **`http://localhost:3000/callback`** no app. As contas secundárias são vinculadas pelo **painel** (seção 3).

### Twitch
1. Crie um app em https://dev.twitch.tv/console/apps (categoria "Chat Bot", cliente "Confidencial").
2. Preencha `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET` e `TWITCH_CHANNEL`.
3. Recomendado: no seu chat, digite `/mod nomedobot`. Moderadores têm limite maior de mensagens.

### Kick
A Kick entrega as mensagens do chat por **webhook**: ela faz uma chamada para um endereço público a cada mensagem. Como o bot roda no seu PC, ele usa um túnel do **ngrok** para ficar acessível pela internet. O túnel é aberto pelo próprio bot.

1. Crie uma conta grátis em https://ngrok.com. Copie o **authtoken** (https://dashboard.ngrok.com/get-started/your-authtoken) e pegue seu **domínio fixo grátis** (https://dashboard.ngrok.com/domains). Preencha `NGROK_AUTHTOKEN` e `NGROK_DOMAIN`.
2. Logado na **conta secundária**, crie um app em https://kick.com/settings/developer:
   - Redirect URL: `http://localhost:3000/callback`
   - Escopos: `user:read`, `channel:read`, `chat:write` e `events:subscribe`
   - **Enable Webhooks**: ligado, com a URL `https://SEU_DOMINIO_NGROK/kick/webhook`
3. Preencha `KICK_CLIENT_ID`, `KICK_CLIENT_SECRET` e `KICK_CHANNEL` (o slug do **seu** canal).

Ao iniciar, o bot se inscreve sozinho no evento de chat do seu canal e confere a assinatura de cada webhook com a chave pública oficial da Kick, então mensagens falsas são recusadas. A cada 30 minutos ele confere se a inscrição continua ativa.

> Prefere o Cloudflare Tunnel (precisa de um domínio próprio)? Deixe `NGROK_AUTHTOKEN` vazio e aponte o túnel para `http://localhost:3001`.

### YouTube
1. No https://console.cloud.google.com, crie um projeto e ative a **YouTube Data API v3**.
2. Em "Tela de consentimento OAuth", adicione o e-mail da conta secundária como usuário de teste.
3. Crie uma credencial OAuth do tipo **App para computador** e preencha `YOUTUBE_CLIENT_ID` e `YOUTUBE_CLIENT_SECRET`.
4. Preencha `YOUTUBE_CHANNEL_ID` (o ID do **seu** canal, que começa com `UC`).
5. A conta secundária precisa ter um canal no YouTube (mesmo vazio) para poder comentar.

> **Cota:** a API do YouTube dá 10.000 unidades por dia. Ler o chat custa cerca de 5 unidades a cada 10s, cada resposta custa 50 e procurar a live custa 2. Numa live de umas 4h, sobra espaço para aproximadamente 50 respostas. Para economizar, aumente `YOUTUBE_MIN_POLL_SECONDS`.

Se você deixar em branco o canal de uma plataforma, ela fica desligada.

## 3. Vincular as contas secundárias (painel)

```bash
npm run painel
```

Abra **http://localhost:3000 numa janela anônima** (Ctrl+Shift+N). Em cada plataforma, clique em **Vincular conta** e faça login com a **conta secundária**. O painel mostra o nome e a foto da conta vinculada, e avisa se, por engano, você vinculou a conta da live. Pelo mesmo painel dá para trocar ou desvincular uma conta.

O painel também abre junto com o bot (`npm start`). Depois de trocar uma conta, reinicie o bot.

## 4. Comandos e timers (painel)

No mesmo painel há duas seções para mensagens prontas, que não usam o Claude:

- **Comandos:** quem digitar `!nome` no chat (ex.: `!discord`) recebe a resposta configurada. Escolha em quais plataformas o comando funciona e quanto tempo ele espera antes de poder ser usado de novo. Use `{user}` na resposta para colocar o nome de quem chamou.
- **Timers:** mensagens que o bot envia sozinho a cada X minutos nos chats escolhidos. Por padrão só enviam com a live no ar. No YouTube, cada mensagem gasta 50 da cota diária.

Tudo fica no arquivo `bot-settings.json` (fora do git) e vale na hora, sem reiniciar o bot.

## 5. Rodar

```bash
npm start
```

O bot só liga as plataformas que têm o canal preenchido no `.env` **e** uma conta vinculada no painel.

## Proteções incluídas
- Modelo **Claude Haiku 5.5** (o mais barato): cerca de US$ 0,0003 por resposta.
- Espera de 60s por pessoa (`USER_COOLDOWN_SECONDS`) e tetos de **6 respostas por minuto** e **300 por dia** (`MAX_REPLIES_PER_MINUTE`, `MAX_REPLIES_PER_DAY`), que dá no máximo uns US$ 0,10 por dia. Tudo editável no painel.
- Para não ter cobrança surpresa: no Console, coloque créditos pré-pagos e deixe a recarga automática desligada.
- Lista de bots que são ignorados (`IGNORE_USERS`). O bot também nunca responde a si mesmo.
- Instruções para resistir a "jailbreak" pelo chat e respostas cortadas no limite de cada plataforma (500 caracteres na Twitch e na Kick, 200 no YouTube).
- Os tokens ficam em `tokens/` e são renovados sozinhos. Nunca compartilhe essa pasta nem o `.env`.
