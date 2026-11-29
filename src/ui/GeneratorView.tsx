import { useEffect, useMemo, useRef, useState } from 'react';
import type { EditorBoard, EditorTool, GameState, GenerateStrategy, LevelData } from '../game/types';
import {
  applyTool,
  createBoard,
  editorBoardToPreview,
  makeLevelId,
  stripOuterWalls,
} from '../game/editor';
import {
  REJECT_REASON_LABELS,
  candidateToLevel,
  editorBoardToTemplate,
  generateCandidates,
  isCandidateAcceptable,
  validateTemplate,
  type CandidateRecord,
  type GenerationReport,
} from '../game/generator';
import { expandStepsToDirs } from '../game/solver';
import { applyMove, initGameState } from '../game/engine';
import type { Dir } from '../game/dirs';
import { BoardCanvas } from './BoardCanvas';
import type { WorkbenchStore } from '../storage/db';

interface GeneratorViewProps {
  store: WorkbenchStore;
  /** 从已有关卡“用当前墙图生成”时传入其 id；为空则从空白墙图开始。 */
  sourceLevelId?: string;
  onDone: () => void;
  showToast: (msg: string) => void;
}

const WALL_TOOLS: { key: EditorTool; label: string }[] = [
  { key: 'wall', label: '墙' },
  { key: 'goal', label: '目标' },
  { key: 'erase', label: '擦除' },
];

const STRATEGY_LABELS: Record<GenerateStrategy, string> = {
  reverse: '倒推拉箱',
  random: '随机抽样',
};

const delay = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

interface ReplayState {
  level: LevelData;
  game: GameState;
  dirs: Dir[];
  index: number;
  title: string;
}

export function GeneratorView({ store, sourceLevelId, onDone, showToast }: GeneratorViewProps) {
  const [width, setWidth] = useState(9);
  const [height, setHeight] = useState(7);
  const [board, setBoard] = useState<EditorBoard>(() => createBoard(9, 7));
  const [tool, setTool] = useState<EditorTool>('wall');

  const [seed, setSeed] = useState('sokoban-001');
  const [threshold, setThreshold] = useState(3);
  const [budget, setBudget] = useState(20000);
  const [maxAttempts, setMaxAttempts] = useState(20);
  const [maxPulls, setMaxPulls] = useState(12);

  const [reports, setReports] = useState<Record<GenerateStrategy, GenerationReport | null>>({
    reverse: null,
    random: null,
  });
  const [running, setRunning] = useState<GenerateStrategy | 'both' | null>(null);
  const [replay, setReplay] = useState<ReplayState | null>(null);
  const replayTimer = useRef<number | null>(null);

  // 从已有关卡载入墙图：取其墙与目标，去掉箱子与玩家，再剥掉外围墙回到作者编辑盘。
  useEffect(() => {
    if (!sourceLevelId) return;
    let cancelled = false;
    void (async () => {
      const level = await store.getLevel(sourceLevelId);
      if (!level || cancelled) return;
      const inner = stripOuterWalls(level);
      inner.cells.forEach((c) => {
        c.box = false;
        c.player = false;
      });
      setWidth(inner.width);
      setHeight(inner.height);
      setBoard(inner);
    })();
    return () => {
      cancelled = true;
    };
  }, [sourceLevelId, store]);

  useEffect(
    () => () => {
      if (replayTimer.current !== null) window.clearInterval(replayTimer.current);
    },
    [],
  );

  const template = useMemo(() => editorBoardToTemplate(board), [board]);
  const templateErrors = useMemo(() => validateTemplate(template), [template]);
  const goalCount = board.cells.filter((c) => c.goal).length;

  const resize = (w: number, h: number) => {
    const nw = Math.min(20, Math.max(4, w));
    const nh = Math.min(16, Math.max(4, h));
    setWidth(nw);
    setHeight(nh);
    setBoard((prev) => {
      const next = createBoard(nw, nh);
      for (let y = 0; y < Math.min(prev.height, nh); y += 1) {
        for (let x = 0; x < Math.min(prev.width, nw); x += 1) {
          next.cells[y * nw + x] = { ...prev.cells[y * prev.width + x] };
        }
      }
      return next;
    });
  };

  const runStrategy = async (strategy: GenerateStrategy): Promise<GenerationReport | null> => {
    if (templateErrors.length > 0) {
      showToast('墙图不合法，请先修正目标与可走格');
      return null;
    }
    setRunning(strategy);
    await delay(30); // 让按钮状态先渲染，再执行同步搜索
    const started = performance.now();
    const report = generateCandidates({
      template,
      seed: seed.trim() || 'default-seed',
      minPushThreshold: Math.max(1, threshold),
      budget: Math.max(1, budget),
      strategy,
      maxAttempts: Math.max(1, maxAttempts),
      maxPulls: Math.max(1, maxPulls),
      now: Date.now(),
    });
    report.stats.elapsedMs = Math.round(performance.now() - started);
    setReports((prev) => ({ ...prev, [strategy]: report }));
    setRunning(null);
    return report;
  };

  const runBoth = async () => {
    setRunning('both');
    await runStrategy('reverse');
    await runStrategy('random');
    setRunning(null);
  };

  const stopReplay = () => {
    if (replayTimer.current !== null) {
      window.clearInterval(replayTimer.current);
      replayTimer.current = null;
    }
    setReplay(null);
  };

  const startReplay = (record: CandidateRecord) => {
    if (record.solve.steps.length === 0) {
      showToast('该候选没有可回放的求解计划（无解或预算未完）');
      return;
    }
    if (replayTimer.current !== null) window.clearInterval(replayTimer.current);
    const level = record.level;
    const dirs = expandStepsToDirs(record.solve.steps);
    const state: ReplayState = {
      level,
      game: initGameState(level),
      dirs,
      index: 0,
      title: `${STRATEGY_LABELS[record.provenance.strategy]}候选 #${record.provenance.attemptIndex + 1}`,
    };
    setReplay(state);
    replayTimer.current = window.setInterval(() => {
      setReplay((cur) => {
        if (!cur) return cur;
        if (cur.index >= cur.dirs.length) {
          if (replayTimer.current !== null) window.clearInterval(replayTimer.current);
          replayTimer.current = null;
          return cur;
        }
        const outcome = applyMove(cur.level, cur.game, cur.dirs[cur.index]);
        if (!outcome.ok) {
          if (replayTimer.current !== null) window.clearInterval(replayTimer.current);
          replayTimer.current = null;
          showToast('回放中断：某一步无法执行');
          return cur;
        }
        return { ...cur, game: outcome.state, index: cur.index + 1 };
      });
    }, 300);
  };

  const saveCandidate = async (record: CandidateRecord) => {
    if (!isCandidateAcceptable(record)) {
      showToast('证据不足或未达门槛，不能进入正式列表');
      return;
    }
    const id = makeLevelId();
    const name = `生成·${seed.trim() || 'seed'}-${record.provenance.strategy === 'reverse' ? '倒推' : '抽样'}#${
      record.provenance.attemptIndex + 1
    }`;
    const level = candidateToLevel(record, id, name, Date.now());
    await store.putLevel(level);
    showToast(`已保存正式关卡：${name}（最少推动 ${level.provenance?.minPushThreshold}+ 已证明）`);
  };

  // 与主编辑器一致：编辑态渲染未补墙的预览层，保证与 editorBoard 下标对齐。
  const previewLevel: LevelData = useMemo(() => editorBoardToPreview(board), [board]);

  return (
    <div className="app">
      <header className="app-header">
        <h1>候选关卡生成器</h1>
        <span className="sub">
          固定墙与目标（箱数 = 目标数 {goalCount}）· 给种子、最少推动门槛与预算 · 难度一律由求解器证明
        </span>
      </header>

      <div className="layout">
        <section className="panel">
          <BoardCanvas
            mode="edit"
            level={previewLevel}
            state={null}
            editorBoard={board}
            onCellClick={(p) => setBoard((b) => applyTool(b, p, tool))}
            onCellDrag={(p) => setBoard((b) => applyTool(b, p, tool))}
          />
          <p className="muted" style={{ marginTop: 10 }}>
            只画墙与目标；箱子与玩家由生成器按种子布置。提交墙图同样外围补一圈墙。
          </p>
          <div className="tool-grid" style={{ marginTop: 10 }}>
            {WALL_TOOLS.map((t) => (
              <button
                key={t.key}
                className={`tool-btn ${tool === t.key ? 'active' : ''}`}
                onClick={() => setTool(t.key)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="btn-row" style={{ marginTop: 12 }}>
            <div className="field" style={{ flex: 1 }}>
              <label>宽（4–20）</label>
              <input
                type="number"
                value={width}
                onChange={(e) => resize(Number(e.target.value), height)}
              />
            </div>
            <div className="field" style={{ flex: 1 }}>
              <label>高（4–16）</label>
              <input
                type="number"
                value={height}
                onChange={(e) => resize(width, Number(e.target.value))}
              />
            </div>
          </div>
          {templateErrors.length > 0 && (
            <ul className="error-list" style={{ marginTop: 10 }}>
              {templateErrors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
        </section>

        <aside className="side">
          <section className="panel">
            <h2 className="section-title">生成参数</h2>
            <div className="field" style={{ marginBottom: 10 }}>
              <label htmlFor="gen-seed">种子（同种子 + 同算法版本可复跑同一批候选）</label>
              <input id="gen-seed" type="text" value={seed} onChange={(e) => setSeed(e.target.value)} />
            </div>
            <div className="btn-row">
              <div className="field" style={{ flex: 1 }}>
                <label>最少推动门槛</label>
                <input
                  type="number"
                  min={1}
                  value={threshold}
                  onChange={(e) => setThreshold(Math.max(1, Number(e.target.value) || 1))}
                />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>求解状态预算</label>
                <input
                  type="number"
                  min={1}
                  value={budget}
                  onChange={(e) => setBudget(Math.max(1, Number(e.target.value) || 1))}
                />
              </div>
            </div>
            <div className="btn-row" style={{ marginTop: 10 }}>
              <div className="field" style={{ flex: 1 }}>
                <label>最多候选/尝试数</label>
                <input
                  type="number"
                  min={1}
                  value={maxAttempts}
                  onChange={(e) => setMaxAttempts(Math.max(1, Number(e.target.value) || 1))}
                />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>倒推最大拉箱深度</label>
                <input
                  type="number"
                  min={1}
                  value={maxPulls}
                  onChange={(e) => setMaxPulls(Math.max(1, Number(e.target.value) || 1))}
                />
              </div>
            </div>
            <div className="btn-row" style={{ marginTop: 12 }}>
              <button
                className="btn primary"
                disabled={running !== null || templateErrors.length > 0}
                onClick={() => void runStrategy('reverse')}
              >
                {running === 'reverse' ? '倒推中…' : '倒推拉箱生成'}
              </button>
              <button
                className="btn"
                disabled={running !== null || templateErrors.length > 0}
                onClick={() => void runStrategy('random')}
              >
                {running === 'random' ? '抽样中…' : '随机抽样生成'}
              </button>
              <button
                className="btn green"
                disabled={running !== null || templateErrors.length > 0}
                onClick={() => void runBoth()}
              >
                {running === 'both' ? '双策略运行中…' : '同墙图双策略对照'}
              </button>
            </div>
          </section>

          {(['reverse', 'random'] as GenerateStrategy[]).map((strategy) => (
            <StrategyReportPanel
              key={strategy}
              strategy={strategy}
              report={reports[strategy]}
              onReplay={startReplay}
              onSave={saveCandidate}
              disabled={running !== null}
            />
          ))}

          <section className="panel">
            <button className="btn" onClick={onDone}>
              返回列表
            </button>
          </section>
        </aside>
      </div>

      {replay && (
        <div className="replay-modal" onClick={stopReplay}>
          <div className="replay-dialog" onClick={(e) => e.stopPropagation()}>
            <h2 className="section-title">{replay.title} · 求解计划回放</h2>
            <BoardCanvas mode="play" level={replay.level} state={replay.game} editorBoard={null} />
            <div className="muted" style={{ margin: '8px 0' }}>
              进度 {replay.index}/{replay.dirs.length}
              {replay.index >= replay.dirs.length ? '（回放结束）' : ''}
            </div>
            <div className="btn-row">
              <button className="btn danger" onClick={stopReplay}>
                关闭回放
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface ReportPanelProps {
  strategy: GenerateStrategy;
  report: GenerationReport | null;
  onReplay: (record: CandidateRecord) => void;
  onSave: (record: CandidateRecord) => Promise<void>;
  disabled: boolean;
}

function StrategyReportPanel({ strategy, report, onReplay, onSave, disabled }: ReportPanelProps) {
  return (
    <section className="panel">
      <h2 className="section-title">
        {STRATEGY_LABELS[strategy]} · 候选报告
      </h2>
      {!report ? (
        <p className="muted">尚未运行。</p>
      ) : (
        <>
          <div className="stat-grid">
            <Stat label="评估候选" value={report.stats.attempts} />
            <Stat label="接受" value={report.stats.accepted} tone="ok" />
            <Stat label="拒绝" value={report.stats.rejected} tone="danger" />
            <Stat label="未完待验" value={report.stats.pending} tone="warn" />
            <Stat label="去重命中" value={report.stats.duplicates} />
            <Stat label="耗时(ms)" value={report.stats.elapsedMs} />
          </div>
          {strategy === 'reverse' && (
            <p className="muted" style={{ marginTop: 8 }}>
              后退撞墙拦截 {report.stats.reverseWallBlocked} 次 · 拉进墙角拦截{' '}
              {report.stats.reverseCornerBlocked} 次
            </p>
          )}
          <div className="reject-chips">
            {(Object.keys(REJECT_REASON_LABELS) as (keyof typeof REJECT_REASON_LABELS)[]).map(
              (reason) =>
                report.stats.rejectCounts[reason] > 0 ? (
                  <span key={reason} className="chip danger">
                    {REJECT_REASON_LABELS[reason]} ×{report.stats.rejectCounts[reason]}
                  </span>
                ) : null,
            )}
          </div>
          <div className="candidate-list">
            {report.candidates.map((c) => (
              <CandidateRow
                key={c.dedupKey}
                record={c}
                onReplay={() => onReplay(c)}
                onSave={() => onSave(c)}
                disabled={disabled}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'ok' | 'warn' | 'danger' }) {
  return (
    <div className={`stat-cell ${tone ?? ''}`}>
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

function CandidateRow({
  record,
  onReplay,
  onSave,
  disabled,
}: {
  record: CandidateRecord;
  onReplay: () => void;
  onSave: () => void;
  disabled: boolean;
}) {
  const { solve, provenance } = record;
  const tagClass =
    record.verdict === 'accepted' ? 'solved' : record.verdict === 'pending' ? 'budget' : 'unsolvable';
  const tagText =
    record.verdict === 'accepted'
      ? `已证明最少 ${solve.minPushes} 推`
      : record.verdict === 'pending'
        ? '预算耗尽·未完待验'
        : REJECT_REASON_LABELS[record.rejectReason!];
  return (
    <div className={`candidate-row ${record.verdict}`}>
      <div className="candidate-head">
        <span className={`tag ${tagClass}`}>{tagText}</span>
        <span className="muted">#{provenance.attemptIndex + 1}</span>
      </div>
      <div className="muted candidate-meta">
        构造 {record.constructedPushes} 推（仅过程，不代替证明） · 实求解探查 {solve.exploredStates}/
        {solve.budget} 状态
        {solve.status === 'solved' && ` · 证明最少 ${solve.minPushes} 推（门槛 ${provenance.minPushThreshold}）`}
        {solve.status === 'budget' &&
          (solve.candidatePushes === null
            ? ' · 暂无候选路线（无候选不等于无解）'
            : ` · 部分候选 ${solve.candidatePushes} 推`)}
      </div>
      <div className="btn-row">
        <button
          className="btn green"
          disabled={disabled || solve.steps.length === 0}
          onClick={onReplay}
        >
          {solve.steps.length === 0 ? '无可回放计划' : '回放求解'}
        </button>
        <button
          className="btn primary"
          disabled={disabled || !isCandidateAcceptable(record)}
          onClick={onSave}
        >
          {record.verdict === 'accepted' ? '保存为正式关卡' : '证据不足不可保存'}
        </button>
      </div>
    </div>
  );
}
