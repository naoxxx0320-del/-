#!/bin/bash
# エステ番長のログインID とパスワードを、この Mac のキーチェーンに保存します（1回だけ。パスワードを変えたらもう一度）。
# パスワードは画面に表示されません。保存したものは自動ログインのときにだけ読み、表示・記録はしません。チャットには貼らないでください。
echo "エステ番長の自動ログインを設定します。"
echo ""
read -r -p "エステ番長のログインID（メールアドレスなど）を入力して Enter： " ESBAN_ID
if [ -z "$ESBAN_ID" ]; then echo "ログインIDが空のため、やめました。"; read -r -p "Enter で閉じます"; exit 1; fi
echo ""
echo "次にパスワードを2回聞かれます（入力しても画面には何も出ません）。"
/usr/bin/security add-generic-password -U -s portal-sync-esban -a "$ESBAN_ID" -w
if [ $? -eq 0 ]; then
  echo ""
  echo "保存しました。いまからエステ番長にログインし直します…"
  cd /Users/takeuchinaomasa/Desktop/portal-sync/repo/tools/portal-sync && /Users/takeuchinaomasa/Desktop/portal-sync/.runtime/node-v22.12.0-darwin-x64/bin/node src/autologin.mjs --site esban
else
  echo "保存できませんでした。もう一度開き直してください。"
fi
echo ""
read -r -p "Enter で閉じます"
