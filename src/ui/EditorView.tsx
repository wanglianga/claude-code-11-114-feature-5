import { useEffect, useMemo, useState } from 'react';
import type { EditorBoard, EditorTool, LevelData } from '../game/types';
import {
  applyTool,
  boardToLevel,
  createBoard,
  editorBoardToPreview,
  stripOuterWalls,
  validateBoard,
} from '../game/editor';
import { BoardCanvas } from './BoardCanvas';
import type { WorkbenchStore } from '../storage/db';

interface EditorViewProps {
  levelId?: string;
  store: WorkbenchStore;
  onDone: () => void;
  onPlay: (id: string) => void;
  onGenerate: (id: string) => void;
  showToast: (msg: string) => void;
}

const TOOLS: { key: EditorTool; label: string }[] = [
  { key: 'wall', label: '墙' },
  { key: 'floor', label: '可走格' },
  { key: 'goal', label: '目标' },
  { key: 'box', label: '箱子' },
  { key: 'player', label: '玩家' },
  { key: 'erase', label: '擦除' },
];

export function EditorView({ levelId, store, onDone, onPlay, onGenerate, showToast }: EditorViewProps) {
  const [name, setName] = useState('未命名关卡');
  const [width, setWidth] = useState(9);
  const [height, setHeight] = useState(7);
  const [board, setBoard] = useState<EditorBoard>(() => createBoard(9, 7));
  const [tool, setTool] = useState<EditorTool>('wall');
  const [loadedId, setLoadedId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!levelId) return;
    void (async () => {
      const level = await store.getLevel(levelId);
      if (!level) {
        setLoadError('关卡不存在，可能已被删除');
        return;
      }
      setName(level.name);
      const inner = stripOuterWalls(level);
      setWidth(inner.width);
      setHeight(inner.height);
      setBoard(inner);
      setLoadedId(level.id);
    })();
  }, [levelId, store]);

  const previewLevel: LevelData = useMemo(
    () => editorBoardToPreview(board),
    [board],
  );

  const validation = useMemo(() => validateBoard(board), [board]);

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

  const save = async (thenPlay: boolean) => {
    if (!validation.ok) {
      showToast('校验未通过，无法保存');
      return;
    }
    const id = loadedId ?? undefined;
    const level = boardToLevel(board, name.trim() || '未命名关卡', id);
    await store.putLevel(level);
    // 棋盘定义变了，旧进度与提示历史不再可靠：清除会话，提示仅留历史（由试玩页判定失效）。
    await store.deleteSession(level.id);
    showToast(thenPlay ? '已保存，进入试玩' : '已保存到本地 IndexedDB');
    if (thenPlay) onPlay(level.id);
    else onDone();
  };

  if (loadError) {
    return (
      <div className="app">
        <p className="error-list">{loadError}</p>
        <button className="btn" onClick={onDone}>
          返回列表
        </button>
      </div>
    );
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1>{loadedId ? '编辑关卡' : '新建关卡'}</h1>
        <span className="sub">提交时自动在外围统一补一圈墙</span>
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
            点击或拖动画格放置当前工具；玩家全局唯一，再次放置会自动移走旧玩家。
          </p>
        </section>

        <aside className="side">
          <section className="panel">
            <h2 className="section-title">关卡信息</h2>
            <div className="field" style={{ marginBottom: 10 }}>
              <label htmlFor="lv-name">名称</label>
              <input
                id="lv-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="btn-row">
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
          </section>

          <section className="panel">
            <h2 className="section-title">工具</h2>
            <div className="tool-grid">
              {TOOLS.map((t) => (
                <button
                  key={t.key}
                  className={`tool-btn ${tool === t.key ? 'active' : ''}`}
                  onClick={() => setTool(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </section>

          <section className="panel">
            <h2 className="section-title">提交校验</h2>
            {validation.ok ? (
              <p className="ok-text">
                校验通过：唯一玩家，箱子与目标等数（{board.cells.filter((c) => c.box).length}
                个），实体均不在墙上。
              </p>
            ) : (
              <ul className="error-list">
                {validation.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
            <div className="btn-row" style={{ marginTop: 12 }}>
              <button
                className="btn primary"
                disabled={!validation.ok}
                onClick={() => void save(false)}
              >
                保存关卡
              </button>
              <button
                className="btn green"
                disabled={!validation.ok}
                onClick={() => void save(true)}
              >
                保存并试玩
              </button>
              <button
                className="btn"
                disabled={!loadedId}
                title={loadedId ? '固定墙与目标，生成新的箱子与玩家初态' : '请先保存关卡，再用其墙图生成'}
                onClick={() => loadedId && onGenerate(loadedId)}
              >
                用当前墙图生成
              </button>
              <button className="btn" onClick={onDone}>
                返回
              </button>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
