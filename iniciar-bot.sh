#!/usr/bin/env bash
# Inicia o bot de chat. Usado pelo atalho da área de trabalho.
# Fechar a janela ou apertar Ctrl+C para o bot.

cd "$(dirname "$0")" || exit 1
export NVM_DIR="$HOME/.nvm"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"
export PATH="$HOME/.local/bin:$PATH" # ant (login do Claude)

printf '\033]0;BOKINHAsp - bot do chat\007' # título da janela
echo "Iniciando o bot... (painel: http://localhost:3000)"
echo "Para parar: feche esta janela ou aperte Ctrl+C."
echo

trap 'echo; echo "Bot parado."; exit 0' INT TERM

while true; do
  node src/index.js
  code=$?
  if [ "$code" -eq 0 ] || [ "$code" -eq 130 ]; then
    break
  fi
  echo
  echo "O bot parou com erro (código $code). Reiniciando em 10 segundos... (Ctrl+C cancela)"
  sleep 10
done
