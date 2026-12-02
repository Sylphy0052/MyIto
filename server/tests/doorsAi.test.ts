import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

// ASK の設定は ai.ts の import 時に読まれるので、先にモックの待ち受けを立ててから import する
let server: Server;
let nextToken = '';
let doorsAi: typeof import('../doorsAi');
let model: Parameters<typeof import('../doorsAi').judgeGuess>[1];

before(async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.end(`${JSON.stringify({ type: 'add_message_token', token: nextToken })}\n`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.ASK_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.ASK_API_KEY = 'test-key';
  process.env.ASK_PROJECT_ID = '1';
  doorsAi = await import('../doorsAi');
  const types = await import('../../shared/types');
  model = types.DOORS_AI_MODELS[0] as typeof model;
});

after(() => {
  server.close();
});

const secret = { answer: 'ペンギン', memo: '飛べない鳥' };
let roomSeq = 0;
const room = () => `T${++roomSeq}`;

describe('judgeGuess', () => {
  it('読めない応答は不正解にせず throw する', async () => {
    nextToken = 'すみません、お答えできません';
    await assert.rejects(doorsAi.judgeGuess(room(), model, secret, 'フラミンゴ'));
  });

  it('verdict が3値以外でも throw する', async () => {
    nextToken = JSON.stringify({ verdict: 'maybe', reason: 'x' });
    await assert.rejects(doorsAi.judgeGuess(room(), model, secret, 'フラミンゴ'));
  });

  it('正しい verdict はそのまま返す', async () => {
    nextToken = JSON.stringify({ verdict: 'close', reason: 'おしい' });
    const result = await doorsAi.judgeGuess(room(), model, secret, '鳥');
    assert.equal(result.verdict, 'close');
  });
});

describe('answerQuestion', () => {
  it('読めない応答は unknown にせず throw する', async () => {
    nextToken = 'すみません、お答えできません';
    await assert.rejects(doorsAi.answerQuestion(room(), model, secret, [], '鳥ですか?'));
  });

  it('5段階以外の rating は throw する', async () => {
    nextToken = JSON.stringify({ rating: 'sometimes' });
    await assert.rejects(doorsAi.answerQuestion(room(), model, secret, [], '鳥ですか?'));
  });

  it('AI が unknown と明示した場合は従来どおり返す', async () => {
    nextToken = JSON.stringify({ rating: 'unknown' });
    assert.equal(await doorsAi.answerQuestion(room(), model, secret, [], '鳥ですか?'), 'unknown');
  });

  it('有効な rating はそのまま返す', async () => {
    nextToken = JSON.stringify({ rating: 'yes' });
    assert.equal(await doorsAi.answerQuestion(room(), model, secret, [], '鳥ですか?'), 'yes');
  });
});
