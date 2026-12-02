# e2e (画面確認スクリプト)

Playwright-coreで複数クライアントを開き、画面と通信を確かめる手動用のスクリプト。CIには載せていない。

## 準備

```
cd scripts/e2e
npm install
```

Chromeは`/usr/bin/google-chrome`を使う (`--no-sandbox`)。別の場所なら環境変数`CHROME_PATH`で指定する (起動は`lib.mjs`にまとめてある)。各スクリプトは`npm run <名前> -- <URL> <出力dir>`でも呼べる (例: `CHROME_PATH=/opt/chrome npm run entry-shot -- http://localhost:47213 ./shots`)。

## 使い方

アプリを`PORT=<ポート> npm start`で起動してから、そのURLを渡す。

| スクリプト | 内容 |
|---|---|
| `lobby-check.mjs <URL> <出力dir>` | お題候補の表示 (ゲストの件数がホストと同じ。AIが返した数だけ出る)・生成中表示・選択の反映 (ホストとゲスト) |
| `doors-check.mjs <URL> <出力dir> [reduced]` | 10の扉を3クライアントで通す。GMランダムの次のGM表示と引き直し、答えの漏えい・承認・残り回数・結果画面。`reduced`でreduced-motion |
| `ai-gm-check.mjs <URL> <出力dir>` | AI GMを1クライアントで通す (19項目)。答えの非公開、質問への回答、失敗の通知・失敗ラベル・順番待ち・取り消し・再試行、解答3種、結果画面、スマホ幅の横あふれ。サーバは`mock-ask-doors.mjs`に向けて起動する |
| `mock-ask-doors.mjs [ポート]` | 10の扉用のASKモック。答えは「ペンギン」固定。質問に「失敗」を含むと、その質問の1回目だけ HTTP 500。解答は「ペンギン」を含むと正解、「鳥」だけだとおしい、それ以外は不正解。答えがテーマに合うかは見られない |
| `ai-live-ui.mjs <URL> <出力dir> [テーマ ...]` | 本物のASKで、テーマごとにAI GMが決めた答えを画面から読んで一覧にする (テーマ省略時は内蔵の8件と指定なし2件)。合っているかは人が出力と画像で判断する。サーバは本物のキーで起動する |
| `howto-shots.mjs <URL> [出力dir]` | アプリ内の遊び方に載せる画面を撮ってwebpで出す。詳細は下の「遊び方の画像を撮り直す」 |
| `ito-miss-check.mjs <URL> <出力dir>` | itoの結果画面の「順番がずれたカード」の一覧を3クライアントで確かめる。1人1枚を大きい順に置いて2行、1人5枚を大きい順に置いて先頭10行と「残り4枚も表示」(押すと14行)、小さい順に置いて一覧が出ないこと、一覧がボタンの後ろにあること、390pxで横あふれしないこと。各場面を撮る |
| `entry-shot.mjs <URL> <出力dir>` | ログイン画面のタイトルを320/360/390/1280px幅で撮る |
| `topic-clamp-check.mjs <URL> <出力dir>` | 390x844で、ゲーム中のお題が3行に省略されること、タップ・Enter・Spaceで全文と3行を切り替えられること、短いお題とロビーでは省略しないこと、ロビーへ戻ると3行に戻ることを、itoと10の扉で確かめる。全文表示は「省略のクラスが無い・3行より多い」で判定する (行数はフォントの字幅で変わるため)。環境変数`CHROME_PATH`でChromeの場所を上書きできる |
| `idle-close-check.mjs <URL> <出力dir>` | 操作の無い部屋がサーバに切られたとき、告知が出て「再接続しています」のバナーが出ないこと、再接続ボタンで同じ部屋へ戻ることを見る。サーバは`ROOM_ACTION_IDLE_MS=60000`で起動する (切断まで最大約2分) |
| `idle-close-sockets.mjs <URL>` | ブラウザを使わず6本のソケットで、放置した部屋だけが切られること、操作を続けた部屋は残ること、tokenだけの入り直しでは延命しないこと、再接続ボタン相当 (`manual`) で戻った部屋は直後の掃除で切られないことを見る。サーバは`ROOM_ACTION_IDLE_MS=60000`で起動する (約3分半)。始めていない部屋を3つ作るので、直前の確認で作った部屋が残っていると、同じIPの未開始ルームの上限 (5部屋) で作成を断られる。続けて流すときはサーバを起動し直す |
| `multiroom18.mjs <URL>` | ブラウザを使わず18本のソケットで、3部屋 (6人) を同時に作って ito (1・2・3枚) と10の扉 (質問5回+解答1回で勝ち) を通す。公開前の数字と答えの非公開、tokenでの席の復帰、他部屋のstateが届かないこと、50本目までの接続と51本目の拒否 (約25秒、26項目) も見る。サーバのゲームログがあれば、3部屋分の`ito:result`と`doors:end`が残る。`socket.io-client`はrepoルートの依存を使う。本番には`docs/knowledge/deploy-ssh-via-powershell.md`の形で流す。localhost以外へは`E2E_ALLOW_REMOTE=1`が要る。51本目は「接続できなかった」で判定するので、サーバ停止でも「断られた」になる (直前の32本が通ることで補う)。途中で失敗すると未開始の部屋が残り、同じIPの上限 (5部屋) で次のcreateが断られることがあるので、続けて流すときはサーバを起動し直す |
| `mock-ask.mjs [ポート]` | ASK APIの簡易モック (お題を1.5秒後に返す)。`ASK_API_URL=http://localhost:47301`で向けて使う (httpはlocalhostだけ許可される)。このとき`ASK_API_KEY`と`ASK_PROJECT_ID`はダミー値 (例: `dummy`と`1`) でよい |

モックは127.0.0.1で待ち受けるため、ホストで起動したサーバからしか届かない。コンテナ内のサーバからは届かない (compose.yamlにhost-gatewayの設定が無く、server/ai.tsがhttpをlocalhost/127.0.0.1/[::1]だけ許すため)。

## 注意

- 仕様を変えるPRでは、関係するe2eを流して期待値も一緒に直す (CIには載っていないので、古くなっても気づけない)
- `npm start`はrepoのルートに`.env`があれば読む (プロセスにある環境変数が優先)。無ければ`ASK_API_KEY`と`ASK_PROJECT_ID`をプロセスの環境変数で渡す
- 撮影したスクリーンショットはrepoに置かない。例外は、アプリ内の遊び方に載せる画像 (`client/public/howto/*.webp`)。配信物なので置く

## 遊び方の画像を撮り直す

UIやルールを変えたら、`howto-shots.mjs`で撮り直して`client/public/howto/`へ出し、画像の差分もcommitする。

```
npm run build   # 先にクライアントをビルドしてサーバを起動する (PORT=<ポート> npm start)
cd scripts/e2e
node howto-shots.mjs <URL>   # 出力先は既定で ../../client/public/howto
```

- itoと10の扉 (GMは人間のホスト) をそれぞれ3クライアントで進め、各手順の画面を`.room`の要素単位で撮る。390px幅・`deviceScaleFactor: 2`・reduced-motionで、ffmpeg (libwebp) でwebpへ変換する
- 数字の配りとお題はランダムなので、撮り直すと中身が変わる
- 撮る枚数を増やしたら、`client/src/HowToIto.tsx`・`HowToDoors.tsx`の`<Step shot="...">`も合わせる

## 遊び方の図解を作り直す

「概要と勝ち方」の図解 (`client/public/howto/ito-diagram.webp`・`doors-diagram.webp`) は撮影ではなく、Codex CLIの画像生成で作った。`howto-shots.mjs`は図解を作らず、上書きもしない。ルールを変えて図解と食い違ったら作り直す。

1. `codex exec --skip-git-repo-check "組込みの画像生成ツール(image_gen)で ... 図解を1枚生成して。横長3:2、白背景のフラットなインフォグラフィック、文字は日本語で大きく短く、誤字なし。内容: <4ステップ> ..."` を流す。生成物は`~/.codex/generated_images/`の下に保存される
2. 誤字と、`HowTo*.tsx`の本文との食い違いを目で確かめる。崩れていたらプロンプトを直して生成し直す
3. 上下の余白を切ってwebpにする: `ffmpeg -i <png> -vf crop=1536:<高さ>:0:<上端>,scale=1200:-1 -c:v libwebp -quality 80 client/public/howto/<名前>.webp`
4. 画像の寸法が変わったら、`HowTo*.tsx`の`<Figure width height>`も合わせる
