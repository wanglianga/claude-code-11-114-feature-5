import { useCallback, useEffect, useState } from 'react';
import type { LevelData } from './game/types';
import { getStore } from './storage/store';
import { buildSampleLevel, SAMPLE_META } from './game/samples';
import { EditorView } from './ui/EditorView';
import { PlayView } from './ui/PlayView';
import { GeneratorView } from './ui/GeneratorView';
import './ui/styles.css';

type View =
  | { kind: 'list' }
  | { kind: 'edit'; levelId?: string }
  | { kind: 'play'; levelId: string }
  | { kind: 'generate'; sourceLevelId?: string };

const store = getStore();

export default function App() {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [levels, setLevels] = useState<LevelData[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLevels(await store.listLevels());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2200);
  }, []);

  const loadSample = useCallback(
    async (key: string) => {
      const level = buildSampleLevel(key);
      await store.putLevel(level);
      // 同名样例可能曾被编辑或试玩，重置其会话，避免恢复到与当前定义不一致的进度。
      await store.deleteSession(level.id);
      await refresh();
      showToast(`已载入样例：${level.name}`);
    },
    [refresh, showToast],
  );

  const removeLevel = useCallback(
    async (id: string) => {
      await store.deleteLevel(id);
      await refresh();
      showToast('关卡及其进度、提示历史已删除');
    },
    [refresh, showToast],
  );

  if (view.kind === 'edit') {
    return (
      <EditorView
        levelId={view.levelId}
        store={store}
        onDone={async () => {
          await refresh();
          setView({ kind: 'list' });
        }}
        onPlay={(id) => setView({ kind: 'play', levelId: id })}
        onGenerate={(id) => setView({ kind: 'generate', sourceLevelId: id })}
        showToast={showToast}
      />
    );
  }

  if (view.kind === 'play') {
    return (
      <PlayView
        levelId={view.levelId}
        store={store}
        onExit={() => setView({ kind: 'list' })}
        onEdit={(id) => setView({ kind: 'edit', levelId: id })}
        showToast={showToast}
      />
    );
  }

  if (view.kind === 'generate') {
    return (
      <GeneratorView
        store={store}
        sourceLevelId={view.sourceLevelId}
        onDone={async () => {
          await refresh();
          setView({ kind: 'list' });
        }}
        showToast={showToast}
      />
    );
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1>推箱工作台</h1>
        <span className="sub">本地编辑 · 试玩 · 最少推动提示 · IndexedDB 存储，无远程服务</span>
      </header>

      <div className="layout">
        <section className="panel" style={{ flex: '2 1 480px' }}>
          <div className="btn-row" style={{ marginBottom: 14 }}>
            <button className="btn primary" onClick={() => setView({ kind: 'edit' })}>
              ＋ 新建关卡
            </button>
            <button className="btn green" onClick={() => setView({ kind: 'generate' })}>
              ⚙ 候选关卡生成器
            </button>
          </div>
          {levels.length === 0 ? (
            <p className="muted">还没有关卡，可新建、生成或从右侧载入内置样例。</p>
          ) : (
            <ul className="level-list">
              {levels.map((lv) => (
                <li key={lv.id} className="level-item">
                  <div>
                    <div>
                      {lv.name}
                      {lv.provenance && (
                        <span className="tag solved" style={{ marginLeft: 8 }}>
                          {lv.provenance.strategy === 'reverse' ? '倒推生成' : '抽样生成'} · 种子
                          {lv.provenance.seed}
                        </span>
                      )}
                    </div>
                    <div className="meta">
                      {lv.width}×{lv.height} · {lv.boxes.length} 箱 · {lv.goals.length} 目标
                      {lv.provenance &&
                        ` · 已证明最少 ${lv.provenance.minPushThreshold} 推以上 · 算法 v${lv.provenance.algorithmVersion}`}
                    </div>
                  </div>
                  <div className="btn-row">
                    <button className="btn green" onClick={() => setView({ kind: 'play', levelId: lv.id })}>
                      试玩
                    </button>
                    <button className="btn" onClick={() => setView({ kind: 'edit', levelId: lv.id })}>
                      编辑
                    </button>
                    <button
                      className="btn"
                      onClick={() => setView({ kind: 'generate', sourceLevelId: lv.id })}
                      title="固定该关墙与目标，重新生成箱子与玩家初态"
                    >
                      用此墙图生成
                    </button>
                    <button className="btn danger" onClick={() => removeLevel(lv.id)}>
                      删除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <aside className="side">
          <section className="panel">
            <h2 className="section-title">内置样例（点击载入）</h2>
            <div className="btn-row" style={{ flexDirection: 'column' }}>
              {SAMPLE_META.map((m) => (
                <button key={m.key} className="btn" onClick={() => loadSample(m.key)}>
                  {m.name}
                  <span className="muted" style={{ marginLeft: 8 }}>
                    {m.description}
                  </span>
                </button>
              ))}
            </div>
          </section>
          <section className="panel">
            <h2 className="section-title">说明</h2>
            <p className="muted">
              所有数据仅保存在浏览器 IndexedDB。提示按“最少推动次数”求解，空走不计；
              改墙、移箱或重开后旧提示只保留为历史，不能直接执行。
            </p>
          </section>
        </aside>
      </div>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
