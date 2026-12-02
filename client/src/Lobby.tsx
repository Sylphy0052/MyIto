import { useRef, useState } from 'react';
import { AnimatePresence, m, type Variants } from 'motion/react';
import { LIMITS, TIME_LIMITS, type RoomView } from '../../shared/types';
import type { Act } from './RoomScreen';
import { SuggestForm, TopicSuggestions } from './TopicSuggestions';
import { AiLobbyPanel } from './AiQa';
import { DoorsSettingsForm, DoorsSummary, MODE_LABEL, ModeToggle, doorsStartBlocker, minPlayers } from './DoorsLobby';

interface Props {
  view: RoomView;
  isHost: boolean;
  act: Act;
  nameOf: (id: string) => string;
}

const SOURCE_LABEL = {
  random: '内蔵リスト',
  custom: '自由入力',
  ai: 'AI生成',
  'ai-fallback': '内蔵リスト (AI失敗)',
} as const;

const rowsVariants: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06 } },
};
const rowVariants: Variants = {
  hidden: { opacity: 0, x: -16 },
  show: { opacity: 1, x: 0, transition: { type: 'spring', stiffness: 300, damping: 26 } },
};

// AIの候補はめくるように1つずつ出す
const candidatesVariants: Variants = {
  show: { transition: { staggerChildren: 0.08 } },
};
const candidateVariants: Variants = {
  hidden: { opacity: 0, y: 16, rotateX: -60 },
  show: { opacity: 1, y: 0, rotateX: 0, transition: { type: 'spring', stiffness: 260, damping: 20 } },
};
// ゲストの待機画面で波打つ裏向きカード
const WAITING_CARD_COUNT = 3;
const WAITING_TILT_DEG = 10;

/** 人数が変わるたびに跳ねる数字 */
function Count({ value }: { value: number }) {
  return (
    // popLayoutは退場する数字をabsoluteにするので、位置の基準になる箱で包む
    <span className="count-box">
      <AnimatePresence mode="popLayout" initial={false}>
        <m.strong
          key={value}
          className="count"
          initial={{ opacity: 0, y: -12, scale: 1.4 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12 }}
          transition={{ type: 'spring', stiffness: 400, damping: 18 }}
        >
          {value}
        </m.strong>
      </AnimatePresence>
    </span>
  );
}

/**
 * AIのお題候補の一覧。onPickを渡すとホスト用に選べ、渡さないと表示だけになる (ホスト以外)。
 * 候補が入れ替わったら、一覧ごと作り直して順に出す
 */
function CandidateList({ view, onPick }: { view: RoomView; onPick?: (index: number) => void }) {
  if (view.topicCandidates.length === 0) return null;
  return (
    <m.ul key={view.topicCandidates.join('\n')} className="topic-candidates" initial="hidden" animate="show" variants={candidatesVariants}>
      {view.topicCandidates.map((t, i) => {
        const isSelected = view.topicSource === 'ai' && view.topic === t;
        return (
          <m.li key={t} variants={candidateVariants}>
            {onPick ? (
              <m.button
                className={isSelected ? 'selected' : undefined}
                disabled={view.aiBusy}
                animate={isSelected ? { scale: [1, 1.04, 1] } : { scale: 1 }}
                transition={{ duration: 0.35 }}
                whileHover={view.aiBusy ? undefined : { y: -2 }}
                onClick={() => onPick(i)}
              >
                {t}
              </m.button>
            ) : (
              <span className={isSelected ? 'candidate-static selected' : 'candidate-static'} aria-current={isSelected || undefined}>
                {t}
                {isSelected && <small className="candidate-badge">選択中</small>}
              </span>
            )}
          </m.li>
        );
      })}
    </m.ul>
  );
}

export function Lobby({ view, isHost, act, nameOf }: Props) {
  const [customTopic, setCustomTopic] = useState('');
  const [genre, setGenre] = useState('');
  const [genreCut, setGenreCut] = useState(false);
  const topicInput = useRef<HTMLInputElement>(null);
  const genreInput = useRef<HTMLInputElement>(null);
  const seated = view.players.filter((p) => p.connected).length;
  const isDoors = view.mode === 'doors';
  const topicLabel = isDoors ? 'テーマ' : 'お題';
  const itoTimeLabel = view.itoTimeLimitMin === 0 ? 'なし' : `${view.itoTimeLimitMin} 分`;
  // 開始ボタンの条件はゲーム種別で変わる。10の扉では指名したGMが接続していること
  const doorsBlocker = isDoors ? doorsStartBlocker(view) : '';
  const minSeated = minPlayers(view);
  const canStart = seated >= minSeated && seated <= LIMITS.maxPlayers && !view.aiBusy && !doorsBlocker;

  if (!isHost) {
    return (
      <m.section className="lobby lobby-waiting" variants={rowsVariants} initial="hidden" animate="show">
        <m.div className="waiting-cards" variants={rowVariants} aria-hidden="true">
          {Array.from({ length: WAITING_CARD_COUNT }, (_, i) => {
            // 中央のカードを0度にして、左右に扇状に傾ける
            const tilt = (i - 1) * WAITING_TILT_DEG;
            return (
              <m.span
                key={i}
                className="waiting-card"
                animate={{ y: [0, -10, 0], rotate: [tilt, tilt * 1.4, tilt] }}
                transition={{ duration: 1.4, repeat: Infinity, ease: 'easeInOut', delay: i * 0.18 }}
              />
            );
          })}
        </m.div>
        <m.p variants={rowVariants}>
          ゲーム: <strong>{MODE_LABEL[view.mode]}</strong> / {isDoors ? '' : `1人 ${view.cardsPerPlayer} 枚 / 制限時間 ${itoTimeLabel} / `}
          {topicLabel}: {SOURCE_LABEL[view.topicSource]}
        </m.p>
        <AiLobbyPanel view={view} isHost={false} act={act} nameOf={nameOf} />
        {isDoors && (
          <m.div variants={rowVariants}>
            <DoorsSummary view={view} />
          </m.div>
        )}
        {view.topicCandidates.length > 0 && (
          <m.div variants={rowVariants}>
            <p className="muted">AIの候補 (選ぶのはホストです)</p>
            <CandidateList view={view} />
          </m.div>
        )}
        <m.div variants={rowVariants}>
          <SuggestForm view={view} act={act} />
          <TopicSuggestions view={view} isHost={false} act={act} />
        </m.div>
        <m.p className="muted" variants={rowVariants}>
          ホストが開始するのを待っています
          <span className="dots" aria-hidden="true">
            <span>.</span>
            <span>.</span>
            <span>.</span>
          </span>{' '}
          (<Count value={seated} />
          人参加中)
        </m.p>
      </m.section>
    );
  }

  return (
    <m.section className="lobby" variants={rowsVariants} initial="hidden" animate="show">
      <m.div className="field-row" variants={rowVariants}>
        <span className="label">ゲーム</span>
        <ModeToggle view={view} act={act} />
      </m.div>
      {isDoors ? (
        <DoorsSettingsForm view={view} act={act} variants={rowVariants} />
      ) : (
        <m.div className="field-row" variants={rowVariants}>
          <span className="label">1人あたりの枚数</span>
          <select value={view.cardsPerPlayer} onChange={(e) => act('settings', { cardsPerPlayer: Number(e.target.value) })}>
            {Array.from({ length: LIMITS.maxCardsPerPlayer }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </m.div>
      )}
      {!isDoors && (
        <m.div className="field-row" variants={rowVariants}>
          <span className="label">制限時間</span>
          <select value={view.itoTimeLimitMin} onChange={(e) => act('settings', { timeLimitMin: Number(e.target.value) })}>
            {TIME_LIMITS.map((n) => (
              <option key={n} value={n}>
                {n === 0 ? 'なし' : `${n} 分`}
              </option>
            ))}
          </select>
        </m.div>
      )}

      <m.div className="field-row" variants={rowVariants}>
        <span className="label">
          {topicLabel} ({SOURCE_LABEL[view.topicSource]})
        </span>
        <m.button
          disabled={view.aiBusy}
          whileTap={{ rotate: 360, scale: 0.9 }}
          transition={{ duration: 0.4 }}
          onClick={() => act('topic:random')}
        >
          ランダム
        </m.button>
      </m.div>
      <m.div className="field-row" variants={rowVariants}>
        <input
          ref={topicInput}
          placeholder={`${topicLabel}を自由入力`}
          value={customTopic}
          maxLength={LIMITS.topic}
          onChange={(e) => setCustomTopic(e.target.value)}
        />
        <button disabled={!customTopic.trim() || view.aiBusy} onClick={() => act('topic:set', { topic: customTopic })}>
          決定
        </button>
      </m.div>
      <m.div className="field-row" variants={rowVariants}>
        <input
          ref={genreInput}
          placeholder={`AI: ジャンル (${LIMITS.genre}文字まで、空でも可)`}
          value={genre}
          maxLength={LIMITS.genre}
          onChange={(e) => {
            setGenre(e.target.value);
            setGenreCut(false);
          }}
        />
        <button className={view.aiBusy ? 'ai-busy' : undefined} disabled={view.aiBusy} onClick={() => act('topic:ai', { genre })}>
          {view.aiBusy ? '生成中...' : `AIで${LIMITS.aiCandidates}案生成`}
        </button>
      </m.div>
      {genreCut && (
        <p className="muted">
          ジャンルは{LIMITS.genre}字までなので、先頭{LIMITS.genre}字だけ入れました
        </p>
      )}
      <CandidateList view={view} onPick={(i) => act('topic:pick', { index: i })} />
      <TopicSuggestions
        view={view}
        isHost
        act={act}
        onUse={(text) => {
          setCustomTopic(text);
          topicInput.current?.focus();
        }}
        onAsk={(text) => {
          setGenre(text.slice(0, LIMITS.genre));
          setGenreCut(text.length > LIMITS.genre);
          genreInput.current?.focus();
        }}
      />

      <m.div variants={rowVariants}>
        <AiLobbyPanel view={view} isHost act={act} nameOf={nameOf} />
      </m.div>

      <m.div variants={rowVariants}>
        <m.button
          className={canStart ? 'primary big shine ready' : 'primary big shine'}
          disabled={!canStart}
          whileTap={{ scale: 0.95 }}
          onClick={() => act('start')}
        >
          {isDoors ? '開始' : '配って開始'} (<Count value={seated} />
          人)
        </m.button>
      </m.div>
      <AnimatePresence>
        {seated > LIMITS.maxPlayers && <p className="muted">{LIMITS.maxPlayers}人以下になると開始できます</p>}
        {doorsBlocker && (
          <m.p key="doors-blocker" className="warn-text" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            {doorsBlocker}
          </m.p>
        )}
        {seated < minSeated && (
          <m.p
            className="muted"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
          >
            2人以上集まると開始できます
          </m.p>
        )}
      </AnimatePresence>
    </m.section>
  );
}
