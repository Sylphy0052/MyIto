---
name: game-log-retrieval
description: 遊んだ内容の記録 (JSONL) の置き場所、取り出し方、jqの例、消えるとき。記事を書くときと、公開版で記録が書けないときに読む
updated: 2026-12-02
---

# 遊んだ内容の記録を取り出す

## 何が残るか

環境変数`GAME_LOG_DIR`が空でないとき、サーバが`game-YYYY-MM-DD.jsonl` (日付はJST) へ1行1イベントで追記する。空なら何も書かない。`compose.yaml`は`GAME_LOG_DIR`が未設定のとき`/app/logs`を既定にし (空文字を渡すと記録しない)、named volume `gamelog`を`/app/logs`へ載せる。

- 共通項目: `t` (ISO時刻)、`room` (ルームコード)、`ev` (イベント名)。操作した人がいれば`pid`・`name`
- 出入り: `room:create` `room:join` `room:leave` `room:disconnect` `room:host` `room:close`、`server:shutdown`
- 操作: socketのイベント名そのまま (`hint` `place` `doors:propose` など)。`payload`と`ok` (失敗なら`error`)
- 節目: `ito:start` `ito:result` `doors:begin` `doors:end`
- AI: `ai:call` (`kind`、`model`、`ms`、`ok`、`userInput`、`response`、`truncated`。system promptは残さない)、`ai:limited`
- 残さないもの: join の`token`・`key`、接続元アドレス
- プレイヤー名と書いた文章は、そのまま入る。repoやGitHubへ載せない。ファイルは所有者だけが読める (0600)
- 1つの文字列は4000字で切り、1日分のファイルが256MBを超えたらその日は書かない (警告が出る)。上限はサーバ1プロセスごとに数える。同じ置き場所へ2つのサーバで書かない
- 古い日のファイルは自動で消えない。置き場所の空きは、取り出した後に手で消して保つ
- 生で`cat`しない (文章の制御文字が端末に出る)。`jq`で読む

## 取り出す

公開用のプロジェクト名を`<公開用プロジェクト>`として、デプロイ先サーバの作業dirで実行する。

```bash
docker compose -p <公開用プロジェクト> cp ito:/app/logs ./game-logs
```

コンテナが止まっているときは、volumeを直接読む。`docker volume ls`で`<公開用プロジェクト>_gamelog`を確かめてから実行する。

```bash
docker run --rm -v <公開用プロジェクト>_gamelog:/logs:ro -v "$PWD":/out node:22-slim cp -r /logs /out/game-logs
```

## jqの例

```bash
# イベントの内訳
jq -r .ev game-logs/*.jsonl | sort | uniq -c
# 1部屋の時系列
jq -r 'select(.room=="ABCD") | [.t,.ev,(.name//""),(.payload|tostring)] | @tsv' game-logs/*.jsonl
# itoの結果 (order は並べた順、misses はずれたカードの添字)
jq -c 'select(.ev=="ito:result") | {t,room,topic,ending,isPerfect,order,misses}' game-logs/*.jsonl
# 10の扉の結果と質問・回答
jq -c 'select(.ev=="doors:end") | {t,room,answer,outcome,proposals:[.proposals[]|{author,text,reply}]}' game-logs/*.jsonl
# AI呼出の失敗
jq -c 'select(.ev=="ai:call" and .ok==false) | {t,room,kind,error}' game-logs/*.jsonl
```

## 消えるとき・書けないとき

- 実体はcomposeのプロジェクト名ごとに別のvolume (`<プロジェクト名>_gamelog`)。別のプロジェクト名で起動すると空の置き場所ができる
- `docker compose rm -f`と`scripts/deploy.sh`の入れ替えでは消えない。`docker compose down -v`と`docker volume rm`で消える
- 公開サーバの初回起動で書けなかったとき (`[gameLog] 記録を書けませんでした`がログに出る) は、volumeが`node`所有を引き継がなかった。ホストにディレクトリを作ってUID 1000へ`chown`し、bind mount (`./logs:/app/logs`) に切り替える
- 書けないときもゲームは止まらない。エラーは1分に1回だけ出る
- OSやWSLごと強制終了した直後は、ファイルの途中に空バイト (NUL) の塊が入り、`jq`が`Cannot index number`で止まることがある (手元で891バイト確認。前後の行は無事)。`tr -d '\0' < game-YYYY-MM-DD.jsonl | jq ...`で読む
