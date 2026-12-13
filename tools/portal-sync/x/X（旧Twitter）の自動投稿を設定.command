#!/bin/bash
# X（旧Twitter）のお店のアカウントへ自動投稿するための設定（最初の1回と、つながりが切れたとき）。
# Client ID・Client Secret はこの Mac のキーチェーンにだけ保存します（入力しても画面には出ません）。チャットには貼らないでください。
cd /Users/takeuchinaomasa/Desktop/portal-sync/repo/tools/portal-sync || exit 1
NODE=/Users/takeuchinaomasa/Desktop/portal-sync/.runtime/node-v22.12.0-darwin-x64/bin/node
echo "X（旧Twitter）の自動投稿を設定します。"
echo ""
echo "先に X の開発者画面（console.x.com）のアプリで、次の2つを済ませてください："
echo "  ・User authentication settings：App permissions を「Read and write」、Type of App を「Web App, Automated App or Bot」"
echo "  ・Callback URI に  http://127.0.0.1:8735/callback  を登録（Website URL は https://aroma-daiamond.com）"
echo ""
read -r -p "済んでいれば Enter（やめるときはこのウィンドウを閉じる）： " _
echo ""
echo "1. 「Keys and tokens」の OAuth 2.0 Client ID を、次の質問に2回貼り付けて Enter（画面には出ません）。"
/usr/bin/security add-generic-password -U -s portal-sync-x-client -a x -w || { echo "保存できませんでした。"; read -r -p "Enter で閉じます"; exit 1; }
echo ""
echo "2. 同じ画面の Client Secret を、次の質問に2回貼り付けて Enter（画面には出ません）。"
/usr/bin/security add-generic-password -U -s portal-sync-x-secret -a x -w || { echo "保存できませんでした。"; read -r -p "Enter で閉じます"; exit 1; }
echo ""
echo "3. いまからブラウザで X が開きます。お店のアカウントでログインして「許可」を押してください。"
"$NODE" src/x-auth.mjs
echo ""
echo "最後に、これから出す予定の投稿を表示します（まだ投稿はしません）："
"$NODE" src/x-post.mjs plan | head -30
echo ""
read -r -p "Enter で閉じます"
