---
name: deploy-ssh-via-powershell
description: WSLからデプロイ先サーバへのsshは届かない。Windows側のsshをpowershell.exe経由で使い、複数コマンドは1つずつ分ける
updated: 2026-12-03
---

# WSLからデプロイ先サーバへのsshは、powershell.exe経由で使う

## 何が起きたか

- WSLで`ssh <deploy-host> '...'`を実行すると、応答が無いまま止まる (2026-10-30に再現。30秒待っても出力なし)。それより前の試行では`ssh: connect to host <deploy-host> port 22: Connection timed out`が出た
- Windows側のOpenSSHで`powershell.exe -NoProfile -Command "ssh <deploy-host> '...'"`とすると、つながる
- Windows側の`scp`に`\\wsl.localhost\...`のパスを渡すと、`stat local ...: Unknown error`で失敗する
- `powershell.exe -NoProfile -Command "ssh <deploy-host> 'docker ps ...; cd ~/dir && git log ...'"`が、`トークン '&&' は、このバージョンでは有効なステートメント区切りではありません`と文字列終端のParserErrorで失敗した (WindowsのPowerShell 5.1)
- `docker ps --format "{{.Names}} ..."`のように二重引用符を入れ子にすると、docker側に引数が分割されて渡り、`"docker ps" accepts no arguments`になった
- `docker inspect --format`のtemplateに二重引用符を使うと、`template parsing error: unclosed action`になった
- 2026-12-03: `powershell.exe`が`UtilAcceptVsock:273: accept4 failed 110`で落ちた。`echo ok`で通るinteropのソケットを選んでから本番のsshを流しても、選んだ直後に切れて同じエラーになった
- 2026-12-03: `'...'`の内側に`docker compose exec ito sh -c "id; ls -ld /app/logs"`と書くと、`id`だけがコンテナで走り、`ls`はデプロイ先のホスト側で走って`No such file or directory`になった。`node -e "..."`は括弧の所でホスト側のbashの構文エラーになった

## なぜ

- WSL2のネットワークからデプロイ先サーバへ経路が無いためと推測している (未確認)。Windows側からは届く
- 外側の`-Command "..."`はPowerShellが先に解釈する。`&&`はPowerShell 5.1の区切りではなく、入れ子の引用符も外側で崩れる。`'...'`の内側の`;`は、リモートのシェルへ届いて通った (`cd <公開用の作業dir>; git log --oneline | head -3; ls -a`で確認)

## どうするか

- デプロイ先での操作は`powershell.exe -NoProfile -Command "ssh <deploy-host> '<command>'"`で行う
- リモートのコマンドは`'`の内側に置き、区切りは`;`にする。`&&`と二重引用符は使わない。失敗したら、コマンドを1つずつ別の呼び出しに分ける
- `docker inspect --format`のtemplateは引用符で囲まず、空白を含まない形で渡す (例: `--format {{.HostConfig.RestartPolicy.Name}}_{{.Config.Cmd}}`)
- ファイルを送るときは`scp`を使わず、WSLでbase64にしたものを標準入力で渡す

  ```sh
  base64 -w0 <file> > <file>.b64
  powershell.exe -NoProfile -Command "ssh <deploy-host> 'base64 -d > ~/<dest>'" < <file>.b64
  ```

- `UtilAcceptVsock`で落ちるときは、コマンドを`ls -t /run/WSL`の新しい順の各ソケット (`WSL_INTEROP=/run/WSL/<ソケット>`) で試し、出力に`UtilAcceptVsock`が出たら次のソケットへ進む
  - 読み取りだけのコマンドと、2回流しても結果が同じコマンドは、そのまま流し直してよい
  - それ以外 (ブランチの作成、`scripts/deploy.sh`など) は、流し直す前にリモートの状態を読み取りのコマンドで確かめる。2026-12-03の観測では、このエラーで落ちた呼び出しではリモートで何も走っていなかった (1本目のソケットで落ちた`git switch -c live-main16`が、2本目で「既にある」と言われずに通った)。ただし途中で切れた場合と出力だけでは区別できない
- ssh越しに`sh -c "..."`や`node -e "..."`を書かない (二重引用符が外側で崩れる)。複雑な処理は自分で書いたスクリプトのファイルにし、上のbase64の手順で送ってから、公開用イメージで流す。2026-12-03に公開版の通し確認で動いた形は次のとおり (公開用イメージは`WORKDIR`が`/app`で、socket.io-clientが本番の依存に入っている。18人・3部屋の通し確認は`scripts/e2e/multiroom18.mjs`がそのまま流せる)

  ```sh
  docker run --rm --network host -v /home/<user>/<名前>.mjs:/app/<名前>.mjs:ro <公開用イメージ> node <名前>.mjs http://localhost:<公開ポート>
  ```

  - `-v`の左辺は絶対パスで書く (相対の名前だとnamed volumeとして扱われる)。コンテナはuid 1000 (`node`) で動くので、送ったファイルが他のユーザーから読める権限か確かめる (2026-12-03は、`base64 -d`で既定のumaskのまま作ったファイルが読めた)
  - `--network host`は公開ポートへlocalhostで届かせるためで、確認のスクリプトを流すときだけ付ける。送ったファイルは使い終えたら消す
- コンテナの環境変数を取り出す操作がhookに拒否されたときの扱いは、[deploy-trial-run-with-env](deploy-trial-run-with-env.md)を見る
