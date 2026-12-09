#!/bin/bash
# 毎日のPDCA（毎朝10:43）で、この Mac の Claude Code が自動で動けるように、長く使える鍵を作ってキーチェーンに保存します（1回だけ。期限が切れたらもう一度）。
# 鍵は画面に表示されますが、このウィンドウの中だけです。チャットやほかの場所には貼らないでください。保存したものは PDCA のときにだけ読み、表示・記録はしません。
BASE="$HOME/Library/Application Support/Claude/claude-code"
B=$(command -v claude)
if [ -z "$B" ]; then B=$(ls -d "$BASE"/*/*/claude.app/Contents/MacOS/claude 2>/dev/null | sort -t/ -k8 -V | tail -1); fi
if [ -z "$B" ] || [ ! -x "$B" ]; then echo "Claude Code が見つかりません。Claude アプリを開いてから、もう一度開いてください。"; read -r -p "Enter で閉じます"; exit 1; fi
echo "毎日のPDCA用に Claude の鍵を作ります。"
echo "1. このあとブラウザが開くので、いつもの Claude のアカウントでログインして「許可」を押してください。"
echo "2. このウィンドウに「sk-ant-」で始まる長い鍵が出たら、それをコピーしてください。"
echo ""
read -r -p "準備ができたら Enter： " _
"$B" setup-token
echo ""
echo "3. いまコピーした鍵を、次の質問に2回貼り付けて Enter（貼っても画面には何も出ません）。"
/usr/bin/security add-generic-password -U -s portal-sync-claude -a claude -w
if [ $? -ne 0 ]; then echo "保存できませんでした。もう一度開き直してください。"; read -r -p "Enter で閉じます"; exit 1; fi
echo ""
echo "保存しました。動くか試します…"
CLAUDE_CODE_OAUTH_TOKEN=$(/usr/bin/security find-generic-password -s portal-sync-claude -w) "$B" -p "「OK」とだけ答えてください" --max-turns 1 --output-format text 2>&1 | tail -2
echo ""
echo "上に「OK」と出ていれば完了です。毎朝10:43に自動で動きます。"
read -r -p "Enter で閉じます"
