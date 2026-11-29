import { describe, expect, it } from 'vitest';
import { MemoryStore } from '../db';
import { boardToLevel, parseAscii } from '../../game/editor';
import { applyMove, initGameState } from '../../game/engine';
import type { HintRecord, LevelData, SessionRecord } from '../../game/types';

const levelOf = (rows: string[]): LevelData => boardToLevel(parseAscii(rows), 't', 'lv1');

describe('本地存储（MemoryStore 与 IndexedDB 同接口）', () => {
  it('关卡保存与恢复内容一致', async () => {
    const store = new MemoryStore();
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    await store.putLevel(lv);
    const got = await store.getLevel('lv1');
    expect(got).toEqual(lv);
    const list = await store.listLevels();
    expect(list).toHaveLength(1);
    // 返回的是副本，修改不影响存储
    got!.name = 'changed';
    expect((await store.getLevel('lv1'))!.name).toBe('t');
  });

  it('试玩进度保存后可恢复，包含玩家、箱子、历史与胜利态', async () => {
    const store = new MemoryStore();
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    await store.putLevel(lv);
    let s = initGameState(lv);
    const r = applyMove(lv, s, 'right');
    if (!r.ok) throw new Error('移动失败');
    s = r.state;
    const session: SessionRecord = {
      levelId: 'lv1',
      player: s.player,
      boxes: s.boxes,
      history: s.history,
      won: s.won,
      epoch: 0,
      updatedAt: 123,
    };
    await store.putSession(session);
    const restored = await store.getSession('lv1');
    expect(restored).toEqual(session);
    expect(restored!.history).toHaveLength(1);
    expect(restored!.history[0].pushed).toBe(true);
  });

  it('提示历史按关卡归集，且只增不改', async () => {
    const store = new MemoryStore();
    const mk = (id: string, status: HintRecord['status']): HintRecord => ({
      id,
      levelId: 'lv1',
      createdAt: Number(id.slice(1)),
      fingerprint: 'fp',
      epoch: 0,
      status,
      minPushes: status === 'solved' ? 2 : null,
      candidatePushes: null,
      exploredStates: 5,
      budget: 100,
      steps: [],
    });
    await store.addHint(mk('h1', 'budget'));
    await store.addHint(mk('h2', 'solved'));
    const hints = await store.listHints('lv1');
    expect(hints.map((h) => h.id)).toEqual(['h1', 'h2']); // 按时间升序
    expect(await store.listHints('other')).toHaveLength(0);
    await store.clearHints('lv1');
    expect(await store.listHints('lv1')).toHaveLength(0);
  });

  it('删除关卡级联清理进度与提示历史', async () => {
    const store = new MemoryStore();
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    await store.putLevel(lv);
    await store.putSession({
      levelId: 'lv1',
      player: lv.player,
      boxes: lv.boxes,
      history: [],
      won: false,
      epoch: 2,
      updatedAt: 1,
    });
    await store.addHint({
      id: 'h1',
      levelId: 'lv1',
      createdAt: 1,
      fingerprint: 'fp',
      epoch: 0,
      status: 'unsolvable',
      minPushes: null,
      candidatePushes: null,
      exploredStates: 1,
      budget: 1,
      steps: [],
    });
    await store.deleteLevel('lv1');
    expect(await store.getLevel('lv1')).toBeUndefined();
    expect(await store.getSession('lv1')).toBeUndefined();
    expect(await store.listHints('lv1')).toHaveLength(0);
  });
});
