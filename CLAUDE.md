# CHATBOT-LIVE

Bot de chat para Twitch, Kick e YouTube que responde com o Claude. Repositório público: https://github.com/Augustotgomes/CHATBOT-LIVE

## Fluxo de trabalho com git (obrigatório)

A `main` só recebe mudanças por Pull Request. Nunca faça commit nem push direto na `main`.

Para cada mudança no código:

1. Atualize a `main` local: `git checkout main && git pull`.
2. Crie uma branch nova a partir dela, com um nome curto que descreva a mudança: `git checkout -b <tipo>/<descricao>`.
   Tipos: `feat/` (função nova), `fix/` (correção), `docs/` (documentação), `chore/` (manutenção, configuração).
   Exemplos: `fix/kick-webhook-timeout`, `feat/comando-pergunta`.
3. Faça os commits nessa branch.
4. Envie a branch: `git push -u origin <branch>`.
5. Abra uma PR da branch para a `main`. Sem o `gh` instalado, use o link
   `https://github.com/Augustotgomes/CHATBOT-LIVE/compare/main...<branch>?expand=1`.
6. Uma branch por mudança: não misture assuntos diferentes na mesma branch. A próxima mudança começa de novo no passo 1.

## Segurança

O repositório é público. Nunca adicione `.env`, nem os arquivos de `tokens/`, nem chaves, tokens ou secrets no código. Antes de cada commit, confira com `git status` o que vai entrar.
