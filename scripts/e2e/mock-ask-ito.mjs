// ASK API の簡易モック (itoのAI参加者用)。テンプレートの中身で、例えの生成・質問への回答・お題の生成を見分けて返す。
// 受けたリクエスト (template と userInput) を記録し、同時に処理中だった件数の最大値も数える (ルーム内で1件ずつ流れているかの確認用)
//
// 返し方はお題 (userInput.topic) と質問の文で変える:
// - お題に「ガード一回」: 例えの1回目は数字入り (作り直しの確認)。作り直しの依頼には数字無しで返す
// - お題に「ガード全部」: 例えを毎回数字入りで返す (作れなかったときの確認)
// - お題に「遅い」: 例えを SLOW_MS 待ってから「古い例え」で返す (待合室へ戻った後に届く古い応答の確認)
// - 質問に「数字教えて」: 回答を毎回数字入りで返す (定型文への置き換えの確認)
// - 質問に「一回だけ」: 回答の1回目だけ数字入りで返す
// - 質問に「失敗」: HTTP 500 を返す (呼出の失敗の確認。ASK側の再試行1回も500)
// - ほかは、例えと理由をそのまま使った回答を返す
//
// 使い方: node mock-ask-ito.mjs [ポート]  ASK_API_URL=http://localhost:<ポート> で向ける (ダミーのキーとプロジェクトでよい)
// 別のスクリプトからは startMockAskIto(port) で起動し、返り値の requests と maxInFlight を見る
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const WORDS = ['りんご', 'みかん', 'ぶどう', 'もも', 'すいか'];
const DELAY_MS = 400;
const SLOW_MS = 3_000;

function token(res, text) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
  res.write(`${JSON.stringify({ type: 'add_message_token', token: text })}\n`);
  res.end();
}

/** 例えの依頼のテンプレートから、名前とカードの数字を読む */
function readHintRequest(template) {
  const name = /- 名前: (.+)/.exec(template)?.[1] ?? '';
  const cards = [...template.matchAll(/- カード(\d+): 数字 (\d+)/g)].map((m) => ({ card: Number(m[1]), value: Number(m[2]) }));
  return { name, cards };
}

/** 回答の依頼から、名前と自分の数字 (テンプレート)・例えと理由 (データの myCards) を読む */
function readReplyRequest(template, input) {
  const name = /- 名前: (.+)/.exec(template)?.[1] ?? '';
  const mine = Array.isArray(input.myCards) ? input.myCards : [];
  const cards = [...template.matchAll(/- myCards の (\d+)番目: 数字 (\d+)/g)].map((m) => ({
    value: Number(m[2]),
    hint: String(mine[Number(m[1]) - 1]?.hint ?? ''),
    reason: String(mine[Number(m[1]) - 1]?.reason ?? ''),
  }));
  return { name, cards };
}

export function startMockAskIto(port) {
  const state = { requests: [], inFlight: 0, maxInFlight: 0 };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {
        /* 空のまま扱う */
      }
      const template = String(body.template ?? '');
      const userInput = String(body.userInput ?? '');
      let input = {};
      try {
        input = JSON.parse(userInput);
      } catch {
        /* お題生成の userInput はJSONではない */
      }
      const isRetry = template.includes('前回の出力は');
      state.requests.push({ template, userInput, isRetry, at: Date.now() });
      state.inFlight++;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      const topic = String(input.topic ?? '');
      const isSlow = topic.includes('遅い');
      setTimeout(
        () => {
          state.inFlight--;
          if (template.includes('{"cards": [{"card": 1')) {
            const { name, cards } = readHintRequest(template);
            const leak = topic.includes('ガード全部') || (topic.includes('ガード一回') && !isRetry);
            const out = cards.map((c) => ({
              card: c.card,
              hint: isSlow ? '古い例え' : leak ? `${c.value}円ショップ` : `${name}の${WORDS[(c.card - 1) % WORDS.length]}`,
              reason: `ひみつメモ:${name}`,
            }));
            return token(res, JSON.stringify({ cards: out }));
          }
          if (template.includes('あなたへの質問 (question)')) {
            const { name, cards } = readReplyRequest(template, input);
            const q = String(input.question?.text ?? '');
            if (q.includes('失敗')) {
              res.writeHead(500, { 'Content-Type': 'text/plain' });
              return res.end('mock failure');
            }
            const first = cards[0];
            if (q.includes('数字教えて') || (q.includes('一回だけ') && !isRetry)) {
              return token(res, `${name}の数字は${first?.value ?? 0}だよ`);
            }
            const said = (input.history ?? []).length;
            return token(
              res,
              `${name}です。例え「${first?.hint ?? ''}」にしたのは、${first?.reason ?? ''}だから。これまでの回答は${'あ'.repeat(said)}件ぶん覚えています`,
            );
          }
          // 上のどれでもなければ、お題の候補として返す (ロビーのお題生成)
          token(res, '朝の眠気の強さ\n');
        },
        isSlow ? SLOW_MS : DELAY_MS,
      );
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ ...state, server, state })));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.argv[2] ?? 47302);
  await startMockAskIto(port);
  console.log(`mock ask (ito AI players) on :${port}`);
}
