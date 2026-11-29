import { describe, expect, it } from 'vitest';
import { boardToLevel, parseAscii } from '../editor';
import { applyMove, initGameState, countPushes, countMoves } from '../engine';
import { reachableRegion } from '../board';
import {
  expandStepsToDirs,
  hintIsRunnable,
  isHintFresh,
  makeFingerprint,
  solveLevel,
  verifyPlan,
} from '../solver';
import { buildSampleLevel } from '../samples';
import type { LevelData } from '../types';
import { posToIdx } from '../dirs';

const levelOf = (rows: string[]): LevelData => boardToLevel(parseAscii(rows), 't');

/** 用引擎逐格执行求解计划，返回最终状态；任何一步非法都会抛错。 */
const replayWithEngine = (lv: LevelData, steps: ReturnType<typeof solveLevel>['steps']) => {
  let s = initGameState(lv);
  const dirs = expandStepsToDirs(steps);
  for (const d of dirs) {
    const r = applyMove(lv, s, d);
    if (!r.ok) throw new Error(`回放失败：${d}（${r.reason}）`);
    s = r.state;
  }
  return s;
};

describe('最少推动求解器', () => {
  it('直线关：给出最少推动解，空走不计入推动数', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    const res = solveLevel(lv);
    expect(res.status).toBe('solved');
    expect(res.minPushes).toBe(2);
    const final = replayWithEngine(lv, res.steps);
    expect(final.won).toBe(true);
    expect(countPushes(final)).toBe(2);
  });

  it('绕箱背：必须空走绕到箱后，walk 路线被还原且可逐格回放', () => {
    const lv = buildSampleLevel('around');
    const res = solveLevel(lv);
    expect(res.status).toBe('solved');
    expect(res.minPushes).toBe(2); // 箱到目标只需两次右推
    const totalWalk = res.steps.reduce((n, st) => n + st.walk.length, 0);
    expect(totalWalk).toBeGreaterThan(0); // 确实存在绕箱背的空走
    const final = replayWithEngine(lv, res.steps);
    expect(final.won).toBe(true);
    expect(countPushes(final)).toBe(res.minPushes);
    expect(countMoves(final)).toBeGreaterThan(res.minPushes!); // 空走步数额外存在
  });

  it('双箱关与封走廊关均可解且回放通关', () => {
    for (const key of ['twin', 'corridor'] as const) {
      const lv = buildSampleLevel(key);
      const res = solveLevel(lv);
      expect(res.status, key).toBe('solved');
      const final = replayWithEngine(lv, res.steps);
      expect(final.won, key).toBe(true);
      expect(countPushes(final), key).toBe(res.minPushes);
    }
  });

  it('封闭目标：完整探查后证明无解，而不是预算问题', () => {
    const lv = buildSampleLevel('sealed');
    const res = solveLevel(lv);
    expect(res.status).toBe('unsolvable');
    expect(res.minPushes).toBeNull();
    expect(res.exploredStates).toBeLessThanOrEqual(res.budget);
  });

  it('预算耗尽报未完成：预算 1 时无候选，但无候选不等于无解（同一关给足预算可解）', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    const tight = solveLevel(lv, { budget: 1 });
    expect(tight.status).toBe('budget');
    expect(tight.minPushes).toBeNull();
    expect(tight.candidatePushes).toBeNull();
    expect(tight.candidate).toEqual([]);
    const full = solveLevel(lv, { budget: 5000 });
    expect(full.status).toBe('solved');
  });

  it('预算耗尽但已有部分进展时返回候选计划，候选可回放且尚未通关', () => {
    // A 箱已在目标上且无可推动边；B 箱一次推动即可上第二个目标；C 箱远离第三个目标。
    const lv = levelOf([
      '###########',
      '#*        #',
      '# @$.  $ .#',
      '###########',
    ]);
    const tight = solveLevel(lv, { budget: 3 });
    expect(tight.status).toBe('budget');
    expect(tight.candidatePushes).not.toBeNull();
    expect(tight.candidate).toHaveLength(tight.candidatePushes!);
    const partial = replayWithEngine(lv, tight.candidate);
    expect(partial.won).toBe(false); // 候选不是完整解
    const onGoal = partial.boxes.filter((b) => lv.goals.some((g) => g.x === b.x && g.y === b.y)).length;
    expect(onGoal).toBeGreaterThanOrEqual(1);
  });

  it('状态按“箱位 + 玩家可达区域”归并：同一区域内位置合并，区域不同不合并', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    // 补墙后 11×5：玩家 (3,2)、箱 (4,2)；上下都是外墙，只能在箱左侧活动。
    const region = reachableRegion(lv.base, lv.boxes, lv.width, lv.height, lv.player);
    expect(region.has(posToIdx({ x: 2, y: 2 }, lv.width))).toBe(true); // 同区域，合并
    expect(region.has(posToIdx({ x: 3, y: 2 }, lv.width))).toBe(true); // 玩家自身
    expect(region.has(posToIdx({ x: 4, y: 2 }, lv.width))).toBe(false); // 箱子格不可达
    // 箱子背后的格子不与玩家同区域（被箱挡住），不能无条件合并。
    expect(region.has(posToIdx({ x: 5, y: 2 }, lv.width))).toBe(false);
  });

  it('推箱封住走廊缺口后，旧可达区域立即失效（区域缩小）', () => {
    // 上下两个房间，隔墙只有一个缺口；把箱子推进缺口即封死下层。
    const lv = levelOf([
      '#######',
      '#     #',
      '# $   #',
      '#### #',
      '# @   #',
      '#######',
    ]);
    // 补墙后：玩家 (3,5)，箱 (3,3)，缺口 (5,4)，下层观察格 (6,5)。
    const lowerCell = { x: 6, y: 5 };
    const before = reachableRegion(lv.base, lv.boxes, lv.width, lv.height, lv.player);
    expect(before.has(posToIdx(lowerCell, lv.width))).toBe(true);

    let s = initGameState(lv);
    // 穿缺口进入上层 -> 绕到箱左侧 -> 右推两次 -> 回到箱上方 -> 下推封缺口。
    const dirs = [
      'right', 'right', 'up', 'up', 'up',
      'left', 'left', 'left', 'down',
      'right', 'right',
      'up', 'right', 'down',
    ] as const;
    for (const d of dirs) {
      const r = applyMove(lv, s, d);
      expect(r.ok, d).toBe(true);
      if (r.ok) s = r.state;
    }
    expect(s.boxes).toContainEqual({ x: 5, y: 4 });
    const after = reachableRegion(lv.base, s.boxes, lv.width, lv.height, s.player);
    expect(after.has(posToIdx(lowerCell, lv.width))).toBe(false);
    expect(after.size).toBeLessThan(before.size);
  });

  it('快照指纹：改墙、移箱、移动玩家都会变化，未变则保持一致', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    const f0 = makeFingerprint(lv);
    expect(isHintFresh(f0, lv)).toBe(true);

    const movedPlayer: LevelData = { ...lv, player: { x: 2, y: 2 } };
    expect(makeFingerprint(movedPlayer)).not.toBe(f0);

    const movedBox: LevelData = {
      ...lv,
      boxes: [{ x: 5, y: 2 }],
    };
    expect(makeFingerprint(movedBox)).not.toBe(f0);

    const changedWall: LevelData = {
      ...lv,
      base: lv.base.map((c, i) => (i === posToIdx({ x: 7, y: 2 }, lv.width) ? 'wall' : c)),
    };
    expect(makeFingerprint(changedWall)).not.toBe(f0);
  });

  it('verifyPlan：合法计划通过，被篡改的计划拒绝', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    const res = solveLevel(lv);
    expect(verifyPlan(lv, lv.boxes, lv.player, res.steps)).toBe(true);
    const tampered = res.steps.map((st) => ({ ...st, dir: 'up' as const }));
    expect(verifyPlan(lv, lv.boxes, lv.player, tampered)).toBe(false);
  });

  it('开局即通关返回 0 推最优解', () => {
    // 单箱直接放在唯一目标上。
    const lv = levelOf(['#####', '# @*#', '#####']);
    const res = solveLevel(lv);
    expect(res.status).toBe('solved');
    expect(res.minPushes).toBe(0);
    expect(res.steps).toEqual([]);
  });

  it('提示可执行判定：指纹或纪元任一不匹配即失效，重开后即使坐标相同也不可执行', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    const res = solveLevel(lv);
    const hint = { fingerprint: res.fingerprint, epoch: 0, status: res.status } as const;
    expect(hintIsRunnable(hint, lv, 0)).toBe(true);
    // 重开导致纪元 +1（坐标可能恰好回到快照），仍不可执行
    expect(hintIsRunnable(hint, lv, 1)).toBe(false);
    // 局面移动导致指纹变化
    const shifted: LevelData = { ...lv, player: { x: 2, y: 2 } };
    expect(hintIsRunnable(hint, shifted, 0)).toBe(false);
    // 未完成求解的提示不可执行
    expect(
      hintIsRunnable({ ...hint, status: 'budget' as const }, lv, 0),
    ).toBe(false);
  });
});
