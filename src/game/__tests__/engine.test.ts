import { describe, expect, it } from 'vitest';
import { boardToLevel, parseAscii } from '../editor';
import {
  applyMove,
  countPushes,
  initGameState,
  leavesGoal,
  restartLevel,
  undoMove,
} from '../engine';
import type { LevelData } from '../types';

/**
 * 注意：boardToLevel 会外围补墙，所有原 ASCII 坐标在 LevelData 中平移 (+1,+1)。
 * 断言一律使用补墙后的坐标。
 */
const levelOf = (rows: string[]): LevelData => boardToLevel(parseAscii(rows), 't');

const play = (lv: LevelData, dirs: readonly ('up' | 'down' | 'left' | 'right')[]) => {
  let s = initGameState(lv);
  for (const d of dirs) {
    const r = applyMove(lv, s, d);
    if (!r.ok) throw new Error(`移动失败：${d}`);
    s = r.state;
  }
  return s;
};

describe('移动与推箱规则', () => {
  it('推墙/出界：玩家与箱子都不动，返回 wall', () => {
    const lv = levelOf(['#####', '#@  #', '#####']);
    const s0 = initGameState(lv);
    // 补墙后玩家 (2,2)，上、左均为外墙
    for (const d of ['up', 'left'] as const) {
      const r = applyMove(lv, s0, d);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe('wall');
    }
    expect(s0.player).toEqual({ x: 2, y: 2 });
  });

  it('普通空走不推箱，历史记录 pushed=false 且推动数为 0', () => {
    const lv = levelOf(['######', '#@   #', '######']);
    const r = applyMove(lv, initGameState(lv), 'right');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.record.pushed).toBe(false);
      expect(r.state.player).toEqual({ x: 3, y: 2 });
      expect(r.state.boxes).toEqual(lv.boxes);
      expect(countPushes(r.state)).toBe(0);
    }
  });

  it('前方有箱且箱后是空可走格才推一箱；不拉、不斜走', () => {
    // 原行：# @$ .  #  补墙后 玩家(3,2) 箱(4,2) 目标(6,2)
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    let s = initGameState(lv);
    const r1 = applyMove(lv, s, 'right');
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.record.pushed).toBe(true);
      expect(r1.state.boxes[r1.record.boxIndex!]).toEqual({ x: 5, y: 2 });
      expect(r1.state.player).toEqual({ x: 4, y: 2 });
      expect(r1.state.won).toBe(false);
      s = r1.state;
    }
    const r2 = applyMove(lv, s, 'right');
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.state.boxes[r2.record.boxIndex!]).toEqual({ x: 6, y: 2 });
      expect(r2.state.won).toBe(true);
    }
  });

  it('双箱相邻：箱后还有箱时拒绝推动（不连推）', () => {
    // 补墙后 玩家(3,2) 箱(4,2)、(5,2)
    const lv = levelOf(['########', '# @$$  #', '########']);
    const r = applyMove(lv, initGameState(lv), 'right');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('blocked');
  });

  it('箱后是墙拒绝推动', () => {
    // 原行 # @$# #：补墙后箱 (4,2)，箱后 (5,2) 为墙
    const lv = levelOf(['#######', '# @$# #', '#######']);
    const r = applyMove(lv, initGameState(lv), 'right');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('blocked');
  });

  it('目标是底层：箱被推离目标后目标仍在，玩家可站上目标格', () => {
    // 双箱布局：一个箱起始在目标上，另一个未到位，因此初始未通关。
    const lv = levelOf(['#########', '#   *   #', '#  @ $ .#', '#########']);
    // 补墙后：箱1+目标1 (5,2)，箱2 (7,3)，目标2 (9,3)，玩家 (4,3)
    expect(initGameState(lv).won).toBe(false);
    let s = play(lv, ['right', 'right', 'up']);
    expect(s.player).toEqual({ x: 6, y: 2 }); // 绕到箱1右侧
    const push = applyMove(lv, s, 'left');
    expect(push.ok).toBe(true);
    if (push.ok) {
      expect(push.record.pushed).toBe(true);
      expect(leavesGoal(lv, push.record)).toBe(true);
      expect(push.state.boxes).toContainEqual({ x: 4, y: 2 });
      // 玩家此时正好站在原目标格 (5,2)，目标依旧存在
      expect(push.state.player).toEqual({ x: 5, y: 2 });
      expect(lv.goals).toContainEqual({ x: 5, y: 2 });
      expect(push.state.won).toBe(false);
    }
  });

  it('撤销：普通移动与推箱都能逐步还原，空历史撤销返回 null', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    let s = play(lv, ['right', 'right']);
    expect(s.boxes[0]).toEqual({ x: 6, y: 2 });
    const u1 = undoMove(lv, s)!;
    expect(u1.boxes[0]).toEqual({ x: 5, y: 2 });
    expect(u1.player).toEqual({ x: 4, y: 2 });
    expect(u1.history).toHaveLength(1);
    const u2 = undoMove(lv, u1)!;
    expect(u2.player).toEqual({ x: 3, y: 2 });
    expect(u2.boxes[0]).toEqual({ x: 4, y: 2 });
    expect(u2.history).toHaveLength(0);
    expect(undoMove(lv, u2)).toBeNull();
  });

  it('撤销通关：通关后撤销胜利态复位为 false，再推仍可通关', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    let s = play(lv, ['right', 'right']);
    expect(s.won).toBe(true);
    const undone = undoMove(lv, s)!;
    expect(undone.won).toBe(false);
    expect(undone.history).toHaveLength(1);
    const again = applyMove(lv, undone, 'right');
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.state.won).toBe(true);
  });

  it('重开：回到初始局面并清空历史与胜利态', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    const moved = play(lv, ['right']);
    expect(moved.history).toHaveLength(1);
    const fresh = restartLevel(lv);
    expect(fresh.player).toEqual(lv.player);
    expect(fresh.boxes).toEqual(lv.boxes);
    expect(fresh.history).toHaveLength(0);
    expect(fresh.won).toBe(false);
  });

  it('通关后拒绝继续移动', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    const won = play(lv, ['right', 'right']);
    expect(won.won).toBe(true);
    expect(applyMove(lv, won, 'right').ok).toBe(false);
    expect(applyMove(lv, won, 'up').ok).toBe(false);
  });
});
