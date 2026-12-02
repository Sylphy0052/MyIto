import { useState } from 'react';
import { LIMITS, type RoomView } from '../../shared/types';
import type { Act } from './RoomScreen';

/** 名前の横に付けるAIの印 */
export function AiBadge() {
  return <span className="ai-badge">AI</span>;
}

/** 待合室のAI参加者の一覧と、ホスト用の追加・外すボタン (itoだけ) */
export function AiLobbyPanel({ view, isHost, act }: { view: RoomView; isHost: boolean; act: Act }) {
  if (view.mode !== 'ito') return null;
  if (!view.aiAvailable && view.aiPlayers.length === 0) return null;
  const nameOf = (id: string) => view.players.find((p) => p.id === id)?.name ?? '?';
  return (
    <div className="ai-lobby">
      {isHost && view.aiAvailable && (
        <button disabled={view.aiPlayers.length >= LIMITS.maxAiPlayers} onClick={() => act('ai:add', {})}>
          AIを追加 ({view.aiPlayers.length} / {LIMITS.maxAiPlayers})
        </button>
      )}
      {view.aiPlayers.length > 0 && (
        <ul className="ai-list">
          {view.aiPlayers.map((a) => (
            <li key={a.id}>
              <strong>{nameOf(a.id)}</strong> <AiBadge /> <span className="muted">{a.persona}</span>
              {isHost && (
                <button className="small" onClick={() => act('ai:remove', { id: a.id })}>
                  外す
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** AIへの質問と回答の欄。送信欄はplaying中だけ。ackのエラーはactが画面上部に出す */
export function AiQa({ view, act }: { view: RoomView; act: Act }) {
  const [aiId, setAiId] = useState('');
  const [question, setQuestion] = useState('');
  if (view.aiPlayers.length === 0) return null;
  const nameOf = (id: string) => view.players.find((p) => p.id === id)?.name ?? '?';
  const target = view.aiPlayers.find((a) => a.id === aiId) ?? view.aiPlayers[0]!;
  const isWaiting = view.aiQa.some((q) => q.aiId === target.id && q.status === 'waiting');
  const canSend = !isWaiting && question.trim().length > 0;
  const send = async () => {
    if (!canSend) return;
    if (await act('ai:ask', { aiId: target.id, question: question.trim() })) setQuestion('');
  };
  const log = [...view.aiQa].sort((a, b) => a.seq - b.seq);

  return (
    <section className="ai-qa">
      <h3>
        AIへの質問 <span className="muted">(全員に見えます)</span>
      </h3>
      {view.phase === 'playing' && (
        <div className="ai-qa-form">
          <select value={target.id} onChange={(e) => setAiId(e.target.value)}>
            {view.aiPlayers.map((a) => (
              <option key={a.id} value={a.id}>
                {nameOf(a.id)}
              </option>
            ))}
          </select>
          <input
            value={question}
            maxLength={LIMITS.aiQuestion}
            placeholder={`質問 (${LIMITS.aiQuestion}字まで)`}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && void send()}
          />
          <button disabled={!canSend} onClick={() => void send()}>
            送る
          </button>
          {isWaiting && <span className="muted">{nameOf(target.id)}が考え中です</span>}
        </div>
      )}
      <ul className="ai-qa-log">
        {log.map((q) => (
          <li key={q.id}>
            <div className="ai-q">
              {q.askerName} → {nameOf(q.aiId)}: {q.question}
            </div>
            <div className={`ai-a ${q.status}`}>
              {nameOf(q.aiId)}: {q.status === 'waiting' ? '考え中…' : q.reply}
            </div>
          </li>
        ))}
        {log.length === 0 && <li className="muted">まだ質問はありません</li>}
      </ul>
    </section>
  );
}
