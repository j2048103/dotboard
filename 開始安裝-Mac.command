#!/bin/bash
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "還沒有安裝 Node.js，正在用 Homebrew 安裝…"; brew install node
  else
    echo "還沒有安裝 Node.js。請到 https://nodejs.org 下載「LTS」版安裝，裝好後再打開這個檔案一次。"
    open https://nodejs.org; read -p "按 Enter 關閉"; exit 1
  fi
fi
node setup/setup.mjs
read -p "按 Enter 關閉"
