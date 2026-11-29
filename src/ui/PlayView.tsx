import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GameState, HintRecord, LevelData } from '../game/types';
import type { Dir } from '../game/dirs';
import { KEY_TO_DIR } from '../game/dirs';
import { applyMove, countMoves, countPushes, initGameState, restartLevel, undoMove } from '../game/engine';
import { reachableRegion } from '../game/board';
import {
  DEFAULT_BUDGET,
  expandStepsToDirs,
  hintIsRunnable,
  solveLevel,
  verifyPlan,
} from '../game/solver';
import { BoardCanvas } from './BoardCanvas';
import type { WorkbenchStore } from '../storage/db';

interface PlayViewProps {
  levelId: string;
  store: WorkbenchStore;
  onExit: () => void;
  onEdit: (id: string) => void;
  showToast: (msg: string) => void;
}

export function PlayView({ levelId, store, onExit, onEdit, showToast }: PlayViewProps) {
  const [level, setLevel] = useState<LevelData | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  const [hints, setHints] = useState<HintRecord[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [solving, setSolving] = useState(false);
  const [budget, setBudget] = useState(DEFAULT_BUDGET);
  const [replaying, setReplaying] = useState(false);
  const [showRegion, setShowRegion] = useState(false);
  // 棋盘纪元：重开即递增，用于让重开前的提示一律失效（即使坐标回到快照）。
  const [epoch, setEpoch] = useState(0);
  const replayTimer = useRef<number | null>(null);
  const gameRef = useRef<GameState | null>(null);
  const levelRef = useRef<LevelData | null>(null);

  useEffect(() => {
    gameRef.current = game;
  }, [game]);
  useEffect(() => {
    levelRef.current = level;
  }, [level]);

  // 载入关卡并恢复本地保存的试玩进度。
  useEffect(() => {
    void (async () => {
      const lv = await store.getLevel(levelId);
      if (!lv) {
        setLoadError('关卡不存在，可能已被删除');
        return;
      }
      setLevel(lv);
      const session = await store.getSession(levelId);
      if (session && session.won !== undefined) {
        setGame({
          player: session.player,
          boxes: session.boxes,
          history: session.history,
          won: session.won,
        });
        setEpoch(session.epoch ?? 0);
        showToast('已恢复上次试玩进度');
      } else {
        setGame(initGameState(lv));
      }
      setHints(await store.listHints(levelId));
    })();
    return () => {
      if (replayTimer.current !== null) window.clearInterval(replayTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [levelId]);

  // 局面变化即自动存盘（撤销、重开、回放均覆盖保存）。
  useEffect(() => {
    if (!level || !game) return;
    void store.putSession({
      levelId: level.id,
      player: game.player,
      boxes: game.boxes,
      history: game.history,
      won: game.won,
      epoch,
      updatedAt: Date.now(),
    });
  }, [level, game, epoch, store]);

  const move = useCallback(
    (dir: Dir) => {
      const lv = levelRef.current;
      const g = gameRef.current;
      if (!lv || !g || replaying) return;
      const outcome = applyMove(lv, g, dir);
      if (outcome.ok) {
        setGame(outcome.state);
      }
    },
    [replaying],
  );

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const dir = KEY_TO_DIR[ev.key];
      if (dir) {
        ev.preventDefault();
        move(dir);
      } else if (ev.key === 'z' || ev.key === 'Z') {
        ev.preventDefault();
        doUndo();
      } else if (ev.key === 'r' || ev.key === 'R') {
        ev.preventDefault();
        doRestart();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move, replaying]);

  const doUndo = () => {
    const lv = levelRef.current;
    const g = gameRef.current;
    if (!lv || !g || replaying) return;
    const prev = undoMove(lv, g);
    if (prev) setGame(prev);
  };

  const doRestart = () => {
    const lv = levelRef.current;
    if (!lv || replaying) return;
    if (replayTimer.current !== null) {
      window.clearInterval(replayTimer.current);
      replayTimer.current = null;
    }
    setReplaying(false);
    setEpoch((e) => e + 1);
    setGame(restartLevel(lv));
  };

  const regionHighlight = useMemo(() => {
    if (!level || !game || !showRegion) return null;
    return reachableRegion(level.base, game.boxes, level.width, level.height, game.player);
  }, [level, game, showRegion]);

  const requestHint = async () => {
    if (!level || !game || solving) return;
    setSolving(true);
    // 让 spinner 先渲染，再执行同步搜索。
    await new Promise((r) => window.setTimeout(r, 30));
    const snapshot: LevelData = {
      ...level,
      player: { ...game.player },
      boxes: game.boxes.map((b) => ({ ...b })),
    };
    const result = solveLevel(snapshot, { budget });
    const record: HintRecord = {
      id: `hint_${Date.now().toString(36)}_${Math.floor(performance.now())}`,
      levelId: level.id,
      createdAt: Date.now(),
      fingerprint: result.fingerprint,
      epoch,
      status: result.status,
      minPushes: result.minPushes,
      candidatePushes: result.candidatePushes,
      exploredStates: result.exploredStates,
      budget: result.budget,
      steps: result.steps,
    };
    await store.addHint(record);
    setHints(await store.listHints(level.id));
    setSolving(false);
  };

  const replayHint = (hint: HintRecord) => {
    const lv = levelRef.current;
    const g = gameRef.current;
    if (!lv || !g || replaying) return;
    const snapshot: LevelData = {
      ...lv,
      player: { ...g.player },
      boxes: g.boxes.map((b) => ({ ...b })),
    };
    if (!hintIsRunnable(hint, snapshot, epoch)) {
      showToast('提示对应快照已变化（改墙/移箱/重开），仅保留历史，不能执行');
      return;
    }
    // 回放前自检：计划必须与当前局面逐格吻合且最终通关。
    const ok = verifyPlan(lv, g.boxes, g.player, hint.steps);
    if (!ok) {
      showToast('路线自检失败，已阻止执行');
      return;
    }
    const dirs = expandStepsToDirs(hint.steps);
    setReplaying(true);
    let i = 0;
    replayTimer.current = window.setInterval(() => {
      const curLv = levelRef.current;
      const curG = gameRef.current;
      if (!curLv || !curG) {
        stopReplay();
        return;
      }
      if (i >= dirs.length) {
        stopReplay();
        return;
      }
      const outcome = applyMove(curLv, curG, dirs[i]);
      i += 1;
      if (!outcome.ok) {
        stopReplay();
        showToast('回放中断：某一步无法执行');
        return;
      }
      setGame(outcome.state);
      if (i >= dirs.length) {
        stopReplay(outcome.state.won ? undefined : '回放结束但未通关，请检查关卡');
      }
    }, 320);
  };

  const stopReplay = (msg?: string) => {
    if (replayTimer.current !== null) {
      window.clearInterval(replayTimer.current);
      replayTimer.current = null;
    }
    setReplaying(false);
    if (msg) showToast(msg);
  };

  if (loadError) {
    return (
      <div className="app">
        <p className="error-list">{loadError}</p>
        <button className="btn" onClick={onExit}>
          返回列表
        </button>
      </div>
    );
  }
  if (!level || !game) {
    return <div className="app muted">载入中…</div>;
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1>{level.name}</h1>
        <span className="sub">方向键/WASD 移动 · Z 撤销 · R 重开 · 进度自动保存到 IndexedDB</span>
      </header>
      <div className="layout">
        <section className="panel">
          {level.provenance && (
            <div className="provenance-banner">
              候选生成 · <b>{level.provenance.strategy === 'reverse' ? '倒推拉箱' : '随机抽样'}</b>
              {' · '}种子 <b>{level.provenance.seed}</b> · 最少推动门槛{' '}
              <b>{level.provenance.minPushThreshold}</b> · 预算 {level.provenance.budget} · 构造{' '}
              {level.provenance.constructedPushes} 推（不代替证明） · 算法 v
              {level.provenance.algorithmVersion} · 同种子复跑可解释本关
            </div>
          )}
          <BoardCanvas
            mode="play"
            level={level}
            state={game}
            editorBoard={null}
            highlight={regionHighlight}
          />
          <div className="stat-row" style={{ marginTop: 12 }}>
            <span>
              步数 <b>{countMoves(game)}</b>
            </span>
            <span>
              推动 <b>{countPushes(game)}</b>
            </span>
            <span>
              目标 <b>{game.boxes.filter((b) => level.goals.some((g) => g.x === b.x && g.y === b.y)).length}</b>
              /{level.goals.length}
            </span>
          </div>
          {game.won && <div className="win-banner" style={{ marginTop: 12 }}>🎉 通关！全部箱子到达目标（可撤销继续调整）</div>}
          <div className="dpad" style={{ marginTop: 14 }}>
            <button className="btn up" disabled={replaying} onClick={() => move('up')}>↑</button>
            <button className="btn left" disabled={replaying} onClick={() => move('left')}>←</button>
            <button className="btn down" disabled={replaying} onClick={() => move('down')}>↓</button>
            <button className="btn right" disabled={replaying} onClick={() => move('right')}>→</button>
          </div>
        </section>

        <aside className="side">
          <section className="panel">
            <h2 className="section-title">操作</h2>
            <div className="btn-row">
              <button className="btn" disabled={replaying || game.history.length === 0} onClick={doUndo}>
                撤销 (Z)
              </button>
              <button className="btn" disabled={replaying} onClick={doRestart}>
                重开 (R)
              </button>
              <button className="btn" onClick={() => onEdit(level.id)} disabled={replaying}>
                编辑
              </button>
              <button className="btn" onClick={onExit}>
                返回列表
              </button>
            </div>
            <label className="muted" style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}>
              <input
                type="checkbox"
                checked={showRegion}
                onChange={(e) => setShowRegion(e.target.checked)}
              />
              高亮当前玩家可达区域（状态归并可视化）
            </label>
          </section>

          <section className="panel">
            <h2 className="section-title">最少推动提示（本地求解）</h2>
            <p className="muted">
              只优化推动次数，空走不计；按“箱位 + 玩家可达区域”归并状态，回放会还原实际行走路线。
            </p>
            <div className="field" style={{ marginBottom: 10 }}>
              <label htmlFor="budget">状态预算（耗尽报未完成与候选，不宣称无解）</label>
              <input
                id="budget"
                type="number"
                min={1}
                max={200000}
                value={budget}
                onChange={(e) => setBudget(Math.max(1, Number(e.target.value) || 1))}
              />
            </div>
            <div className="btn-row">
              <button className="btn primary" disabled={solving || replaying} onClick={() => void requestHint()}>
                {solving ? '求解中…' : '请求提示'}
              </button>
            </div>
          </section>

          <section className="panel">
            <h2 className="section-title">提示历史</h2>
            {hints.length === 0 ? (
              <p className="muted">暂无提示。</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {[...hints].reverse().map((h) => {
                  const fresh = hintIsRunnable(
                    h,
                    { ...level, player: game.player, boxes: game.boxes },
                    epoch,
                  );
                  return (
                    <div key={h.id} className={`hint-item ${fresh ? '' : 'stale'}`}>
                      <div>
                        <span className={`tag ${h.status}`}>
                          {h.status === 'solved'
                            ? `已证明最少 ${h.minPushes} 推`
                            : h.status === 'budget'
                              ? '预算耗尽·未完成'
                              : '已证明无解'}
                        </span>
                        {!fresh && <span className="tag stale" style={{ marginLeft: 6 }}>快照已变化·仅历史</span>}
                      </div>
                      <div className="muted">
                        探查 {h.exploredStates}/{h.budget} 状态 ·{' '}
                        {h.status === 'budget'
                          ? h.candidatePushes === null
                            ? '暂无候选路线（无候选不等于无解）'
                            : `候选 ${h.candidatePushes} 推`
                          : h.status === 'solved'
                            ? `路线含 ${h.steps.reduce((n, s) => n + s.walk.length + 1, 0)} 步行走`
                            : '所有可达状态均无法通关'}
                      </div>
                      <div className="btn-row">
                        <button
                          className="btn green"
                          disabled={!fresh || h.status !== 'solved' || replaying}
                          onClick={() => replayHint(h)}
                        >
                          {fresh ? '按提示自动回放' : '不可执行'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
