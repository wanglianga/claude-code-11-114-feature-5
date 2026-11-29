import { describe, expect, it } from 'vitest';
import { boardToLevel, parseAscii } from '../editor';
import { applyMove, countPushes, initGameState } from '../engine';
import { reachableRegion } from '../board';
import { expandStepsToDirs, verifyPlan } from '../solver';
import {
  ALGORITHM_VERSION,
  Rng,
  createRng,
  hashSeed,
} from '../rng';
import {
  buildForwardPlan,
  candidateDedupKey,
  candidateToLevel,
  checkReversePull,
  editorBoardToTemplate,
  generateCandidates,
  isCandidateAcceptable,
  levelToTemplate,
  precheckCandidate,
  validateTemplate,
  type GenerationOptions,
  type WallTemplate,
} from '../generator';
import type { CellType, LevelData, PushStep } from '../types';
import { idxToPos, posToIdx, type Pos } from '../dirs';
import { MemoryStore } from '../../storage/db';

const levelOf = (rows: string[]): LevelData => boardToLevel(parseAscii(rows), 't');

const templateOf = (rows: string[]): WallTemplate => {
  const lv = levelOf(rows);
  return { width: lv.width, height: lv.height, base: lv.base, goals: lv.goals };
};

const baseOpts = (
  rows: string[],
  extra: Partial<GenerationOptions> = {},
): GenerationOptions => ({
  template: templateOf(rows),
  seed: 'hello',
  minPushThreshold: 3,
  budget: 20000,
  strategy: 'reverse',
  maxAttempts: 20,
  maxPulls: 12,
  now: 1000,
  ...extra,
});

const FOUR_GOAL_ROOM = [
  '#########',
  '#       #',
  '# .   . #',
  '#       #',
  '# .   . #',
  '#       #',
  '#########',
];

/** 用引擎逐格执行计划，任何一步非法即抛错，返回最终状态。 */
const replayWithEngine = (lv: LevelData, steps: PushStep[]) => {
  let s = initGameState(lv);
  for (const d of expandStepsToDirs(steps)) {
    const r = applyMove(lv, s, d);
    if (!r.ok) throw new Error(`回放失败：${d}（${r.reason}）`);
    s = r.state;
  }
  return s;
};

describe('确定性随机数', () => {
  it('同种子严格同序列，异种子不同序列', () => {
    const a = createRng('seed-7');
    const b = createRng('seed-7');
    const seqA = Array.from({ length: 32 }, () => a.next());
    const seqB = Array.from({ length: 32 }, () => b.next());
    expect(seqB).toEqual(seqA);
    const c = createRng('seed-8');
    expect(Array.from({ length: 32 }, () => c.next())).not.toEqual(seqA);
  });

  it('数字种子经 hashSeed 折叠为稳定的 32 位无符号整数，int 永远落在闭区间内', () => {
    const h1 = hashSeed(42);
    const h2 = hashSeed(42);
    expect(h1).toBe(h2);
    expect(Number.isInteger(h1)).toBe(true);
    expect(h1).toBeGreaterThanOrEqual(0);
    expect(h1).toBeLessThanOrEqual(0xffffffff);
    const rng = new Rng(99);
    for (let i = 0; i < 200; i += 1) {
      const n = rng.int(3, 7);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(7);
    }
  });

  it('shuffle 是确定性的且保持元素多重集', () => {
    const r1 = createRng('s');
    const r2 = createRng('s');
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    const a = r1.shuffle(items);
    const b = r2.shuffle(items);
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual(items);
    expect(items).toEqual([1, 2, 3, 4, 5, 6, 7, 8]); // 入参不被修改
  });
});

describe('墙图模板校验', () => {
  it('目标落在墙上、无目标、可走格不足都报错', () => {
    const lv = levelOf(['#####', '#@$.#', '#####']);
    const wallGoal: WallTemplate = {
      ...templateOf(['#####', '#@ .#', '#####']),
      goals: [{ x: 1, y: 1 }], // (1,1) 是外墙
    };
    expect(validateTemplate(wallGoal)).toContainEqual(
      expect.stringContaining('落在墙上'),
    );
    const noGoals: WallTemplate = { width: lv.width, height: lv.height, base: lv.base, goals: [] };
    expect(validateTemplate(noGoals).join('')).toContain('目标');
    const tight: WallTemplate = {
      width: 3,
      height: 3,
      base: ['wall', 'wall', 'wall', 'wall', 'floor', 'wall', 'wall', 'wall', 'wall'],
      goals: [{ x: 1, y: 1 }],
    };
    expect(validateTemplate(tight).join('')).toContain('可走格不足');
  });

  it('合法模板无错误', () => {
    expect(validateTemplate(templateOf(FOUR_GOAL_ROOM))).toEqual([]);
  });
});

describe('初态预检拦截（不调用求解器）', () => {
  it('初态已完成：箱全在目标上', () => {
    const lv = levelOf(['#####', '#@* #', '#####']);
    expect(precheckCandidate(lv)).toBe('already-solved');
  });

  it('角落无解：非目标格箱子卡在外墙角', () => {
    // 箱位于补墙后的 (2,2)，上、左都是外墙；目标在右侧。
    const lv = levelOf(['#####', '#$ .#', '#@  #', '#####']);
    expect(precheckCandidate(lv)).toBe('corner-deadlock');
  });

  it('玩家被内墙隔开、接触不到任何箱子（箱子本身不在墙角）', () => {
    // 补墙后：隔墙列 x=5 上下封死，玩家在左室，箱在右室开阔处（四邻皆可走格）。
    const lv = levelOf([
      '#########',
      '#@  # . #',
      '#   # $ #',
      '#   #   #',
      '#########',
    ]);
    expect(precheckCandidate(lv)).toBe('no-reachable-push');
  });

  it('合法初态预检通过返回 null', () => {
    const lv = levelOf(['#########', '# @$ .  #', '#########']);
    expect(precheckCandidate(lv)).toBeNull();
  });
});

/** 直接构造 size×size、仅外围一圈墙的开放墙图，避免补墙与多箱干扰单格核验。 */
const openTemplate = (size: number, goals: Pos[]): WallTemplate => {
  const base: CellType[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const wall = x === 0 || y === 0 || x === size - 1 || y === size - 1;
      base.push(wall ? 'wall' : 'floor');
    }
  }
  return { width: size, height: size, base, goals };
};

describe('倒推三格核验 checkReversePull', () => {
  const tpl = openTemplate(9, [{ x: 4, y: 4 }]);

  it('后退格是外墙时判 back-blocked（后退撞墙拦截）', () => {
    // 反向拉箱：dir 是它对应的前推方向，箱实际移动到 boxBefore−v，玩家再退到 boxBefore−2v。
    // 箱 (2,4)，前推方向 right（v=(1,0)）：箱退到 (1,4)，玩家退到 (0,4) 即外墙。
    const boxes = [{ x: 2, y: 4 }];
    const region = reachableRegion(tpl.base, boxes, tpl.width, tpl.height, { x: 4, y: 2 });
    expect(region.has(posToIdx({ x: 1, y: 4 }, tpl.width))).toBe(true); // 原站位可达
    const pull = checkReversePull(tpl, boxes, region, 0, 'right');
    expect(pull.ok).toBe(false);
    if (!pull.ok) expect(pull.reason).toBe('back-blocked');
  });

  it('后退格被另一箱占据也判 back-blocked', () => {
    // 主箱 (4,4) 以前推方向 right 倒拉：箱退到 (3,4)，玩家退到 (2,4)，该处放第二个箱。
    const boxes = [
      { x: 4, y: 4 },
      { x: 2, y: 4 },
    ];
    const region = reachableRegion(tpl.base, boxes, tpl.width, tpl.height, { x: 4, y: 6 });
    expect(region.has(posToIdx({ x: 3, y: 4 }, tpl.width))).toBe(true);
    const pull = checkReversePull(tpl, boxes, region, 0, 'right');
    expect(pull.ok).toBe(false);
    if (!pull.ok) expect(pull.reason).toBe('back-blocked');
  });

  it('站位不可达判 stand-unreachable，优先于后退格判定', () => {
    const boxes = [{ x: 4, y: 4 }];
    // 只给一个远离箱后的单格可达区：任何箱后格都不在其中。
    const isolated = new Set<number>([posToIdx({ x: 7, y: 7 }, tpl.width)]);
    const pull = checkReversePull(tpl, boxes, isolated, 0, 'down');
    expect(pull.ok).toBe(false);
    if (!pull.ok) expect(pull.reason).toBe('stand-unreachable');
  });

  it('三格都合法时返回新箱位与后退格', () => {
    const boxes = [{ x: 4, y: 4 }];
    // 前推方向 up（v=(0,-1)）：箱退到 (4,5)，玩家退到 (4,6)，玩家本就在 (4,6)。
    const region = reachableRegion(tpl.base, boxes, tpl.width, tpl.height, { x: 4, y: 6 });
    const pull = checkReversePull(tpl, boxes, region, 0, 'up');
    expect(pull.ok).toBe(true);
    if (pull.ok) {
      expect(pull.boxAfter).toEqual({ x: 4, y: 5 });
      expect(pull.playerAfter).toEqual({ x: 4, y: 6 });
    }
  });
});

describe('候选生成：倒推策略', () => {
  it('同种子同参数复跑得到逐候选一致的报告（含种子与算法版本）', () => {
    const r1 = generateCandidates(baseOpts(FOUR_GOAL_ROOM));
    const r2 = generateCandidates(baseOpts(FOUR_GOAL_ROOM));
    expect(r2.algorithmVersion).toBe(ALGORITHM_VERSION);
    expect(JSON.stringify(r2.candidates)).toEqual(JSON.stringify(r1.candidates));
    expect(JSON.stringify(r2.stats)).toEqual(JSON.stringify(r1.stats));
    const r3 = generateCandidates(baseOpts(FOUR_GOAL_ROOM, { seed: 'another-seed' }));
    expect(JSON.stringify(r3.candidates)).not.toEqual(JSON.stringify(r1.candidates));
  });

  it('接受的候选证据齐全：有解、未完成、最少推动达门槛、计划可回放通关', () => {
    const report = generateCandidates(baseOpts(FOUR_GOAL_ROOM));
    expect(report.templateValid).toBe(true);
    const accepted = report.candidates.filter((c) => c.verdict === 'accepted');
    expect(accepted.length).toBeGreaterThan(0);
    for (const c of accepted) {
      expect(c.solve.status).toBe('solved');
      expect(c.solve.minPushes).toBeGreaterThanOrEqual(3);
      expect(c.solve.minPushes).toBe(c.solve.steps.length);
      expect(c.constructedPushes).toBeGreaterThan(0);
      expect(c.provenance.strategy).toBe('reverse');
      expect(c.provenance.seed).toBe('hello');
      expect(c.provenance.algorithmVersion).toBe(ALGORITHM_VERSION);
      expect(verifyPlan(c.level, c.level.boxes, c.level.player, c.solve.steps)).toBe(true);
      const final = replayWithEngine(c.level, c.solve.steps);
      expect(final.won).toBe(true);
      expect(countPushes(final)).toBe(c.solve.minPushes);
      // 初态必须未完成。
      expect(initGameState(c.level).won).toBe(false);
    }
    // 统计口径自洽。
    const { stats } = report;
    expect(stats.attempts).toBe(stats.accepted + stats.rejected + stats.pending);
    expect(report.candidates).toHaveLength(stats.attempts);
  });

  it('倒推轨迹倒序重建的前推计划逐格合法且通关，长度等于构造步数', () => {
    const report = generateCandidates(baseOpts(FOUR_GOAL_ROOM));
    const c = report.candidates.find((x) => x.verdict === 'accepted' && x.reverseTrace)!;
    expect(c.reverseTrace).toBeDefined();
    const plan = buildForwardPlan(c.level, c.reverseTrace!);
    expect(plan).not.toBeNull();
    expect(plan).toHaveLength(c.constructedPushes);
    expect(verifyPlan(c.level, c.level.boxes, c.level.player, plan!)).toBe(true);
    expect(replayWithEngine(c.level, plan!).won).toBe(true);

    // 篡改轨迹方向后，构造自检必须识别出非法前推。
    const tampered = c.reverseTrace!.map((m, i) =>
      i === 0 ? { ...m, dir: 'up' as const } : m,
    );
    const bad = buildForwardPlan(c.level, tampered);
    expect(bad === null || !verifyPlan(c.level, c.level.boxes, c.level.player, bad)).toBe(true);
  });

  it('长构造却有短解：门槛高于实际最少推动时一律拒绝并记 below-threshold', () => {
    const report = generateCandidates(baseOpts(FOUR_GOAL_ROOM, { minPushThreshold: 99 }));
    expect(report.stats.accepted).toBe(0);
    expect(report.stats.rejectCounts['below-threshold']).toBeGreaterThan(0);
    const rejected = report.candidates.find((c) => c.rejectReason === 'below-threshold')!;
    expect(rejected.solve.status).toBe('solved');
    expect(rejected.solve.minPushes!).toBeLessThan(99);
    expect(isCandidateAcceptable(rejected)).toBe(false);
  });

  it('预算耗尽只记未完待验：不宣称无解、不入选，证据保留 budget 状态', () => {
    const report = generateCandidates(baseOpts(FOUR_GOAL_ROOM, { budget: 1 }));
    expect(report.candidates.length).toBeGreaterThan(0);
    for (const c of report.candidates) {
      expect(c.verdict).toBe('pending');
      expect(c.rejectReason).toBeUndefined();
      expect(c.solve.status).toBe('budget');
      expect(isCandidateAcceptable(c)).toBe(false);
    }
    expect(report.stats.pending).toBe(report.candidates.length);
    expect(report.stats.rejected).toBe(0);
  });

  it('后退撞墙被计入统计，且小墙图不会产出非法拉箱候选', () => {
    const report = generateCandidates(
      baseOpts(['#######', '# @   #', '# . . #', '#     #', '#######'], { maxAttempts: 10 }),
    );
    expect(report.stats.reverseWallBlocked).toBeGreaterThan(0);
    for (const c of report.candidates) {
      // 任何进入评估的候选都不能在预检阶段是角落死锁。
      expect(c.rejectReason).not.toBe('corner-deadlock');
    }
  });
});

describe('候选生成：随机抽样策略', () => {
  it('每个候选记录自洽：拒因/未完/接受三态与证据一致', () => {
    const report = generateCandidates(
      baseOpts(FOUR_GOAL_ROOM, { strategy: 'random', seed: 'rng-1', maxAttempts: 10 }),
    );
    expect(report.templateValid).toBe(true);
    expect(report.candidates.length).toBeLessThanOrEqual(24);
    for (const c of report.candidates) {
      expect(c.provenance.strategy).toBe('random');
      expect(c.provenance.constructedPushes).toBe(0);
      if (c.verdict === 'rejected') {
        expect(c.rejectReason).toBeDefined();
      } else if (c.verdict === 'pending') {
        expect(c.rejectReason).toBeUndefined();
        expect(c.solve.status).toBe('budget');
      } else {
        expect(c.solve.status).toBe('solved');
        expect(isCandidateAcceptable(c)).toBe(true);
      }
    }
  });

  it('随机抽样确实拦截角落无解、初态已完成与玩家接触不到箱子（固定种子可复现）', () => {
    const rows = ['#######', '#     #', '#  .   #', '#     #', '#######'];
    const report = generateCandidates(
      baseOpts(rows, { strategy: 'random', seed: 'trap', maxAttempts: 40, minPushThreshold: 1 }),
    );
    expect(report.stats.rejectCounts['corner-deadlock']).toBeGreaterThan(0);
    expect(report.stats.rejectCounts['already-solved']).toBeGreaterThan(0);
    expect(report.stats.rejectCounts['no-reachable-push']).toBeGreaterThan(0);
    // 同种子复跑拒因计数一致。
    const again = generateCandidates(
      baseOpts(rows, { strategy: 'random', seed: 'trap', maxAttempts: 40, minPushThreshold: 1 }),
    );
    expect(again.stats.rejectCounts).toEqual(report.stats.rejectCounts);
  });

  it('两种策略各自独立运行，不要求产出相同布局', () => {
    const rev = generateCandidates(baseOpts(FOUR_GOAL_ROOM, { strategy: 'reverse' }));
    const rnd = generateCandidates(
      baseOpts(FOUR_GOAL_ROOM, { strategy: 'random', seed: 'hello', maxAttempts: 10 }),
    );
    expect(rev.stats.strategy).toBe('reverse');
    expect(rnd.stats.strategy).toBe('random');
    expect(rev.candidates.length).toBeGreaterThan(0);
  });
});

describe('去重与正式关卡转换', () => {
  it('去重键：墙/目标/箱相同且玩家在同一可达区则相同，换箱位则不同', () => {
    const lv = levelOf([
      '#########',
      '#       #',
      '# @$  . #',
      '#       #',
      '#########',
    ]);
    const key1 = candidateDedupKey(lv);
    const region = reachableRegion(lv.base, lv.boxes, lv.width, lv.height, lv.player);
    const otherCell = [...region].map((i) => idxToPos(i, lv.width)).find(
      (p) => !(p.x === lv.player.x && p.y === lv.player.y),
    )!;
    const movedPlayer: LevelData = { ...lv, player: otherCell };
    expect(candidateDedupKey(movedPlayer)).toBe(key1); // 空走换起点不算新关
    const movedBox: LevelData = { ...lv, boxes: [{ ...lv.boxes[0], x: lv.boxes[0].x + 1 }] };
    expect(candidateDedupKey(movedBox)).not.toBe(key1);
  });

  it('同墙图重复初态计入 duplicates，不产生重复候选', () => {
    // 极小可走空间下随机抽样大量碰撞同一布局。
    const rows = ['#####', '# . #', '#   #', '#####'];
    const report = generateCandidates(
      baseOpts(rows, { strategy: 'random', seed: 'dup', maxAttempts: 30, minPushThreshold: 1 }),
    );
    const keys = report.candidates.map((c) => c.dedupKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(report.stats.duplicates).toBeGreaterThan(0);
  });

  it('candidateToLevel：证据齐全才转正式关卡并保存 provenance，否则抛错', async () => {
    const report = generateCandidates(baseOpts(FOUR_GOAL_ROOM));
    const accepted = report.candidates.find((c) => c.verdict === 'accepted')!;
    const level = candidateToLevel(accepted, 'lv_formal_1', '正式关卡', 5000);
    expect(level.id).toBe('lv_formal_1');
    expect(level.name).toBe('正式关卡');
    expect(level.provenance?.seed).toBe('hello');
    expect(level.provenance?.minPushThreshold).toBe(3);

    // 经存储层往返后 provenance 完整保留，支撑同种子复跑解释。
    const store = new MemoryStore();
    await store.putLevel(level);
    const restored = await store.getLevel('lv_formal_1');
    expect(restored!.provenance).toEqual(level.provenance);

    const rejected = report.candidates.find((c) => c.verdict !== 'accepted')!;
    expect(() => candidateToLevel(rejected, 'x', 'x', 1)).toThrow();
  });

  it('editorBoardToTemplate：只保留墙与目标并补外围墙，levelToTemplate 还原一致', () => {
    const board = parseAscii(['#####', '# . #', '#   #', '#####']);
    const tpl = editorBoardToTemplate(board);
    // 补外围墙后尺寸 +2。
    expect(tpl.width).toBe(board.width + 2);
    expect(tpl.height).toBe(board.height + 2);
    expect(tpl.goals).toHaveLength(1);
    // 模板里没有箱与玩家信息，箱数由目标数在生成时确定。
    const lv = levelOf(['#####', '# . #', '#   #', '#####']);
    const back = levelToTemplate(lv);
    expect(back.base).toEqual(lv.base);
    expect(back.goals).toEqual(lv.goals);
    expect(back.width).toBe(lv.width);
  });
});

describe('端到端：从墙图模板到正式关卡', () => {
  it('正式关卡可由引擎从零通关，且证明推数与门槛、出身证据一致', async () => {
    const report = generateCandidates(baseOpts(FOUR_GOAL_ROOM, { seed: 'e2e', minPushThreshold: 2 }));
    const accepted = report.candidates.filter((c) => c.verdict === 'accepted');
    expect(accepted.length).toBeGreaterThan(0);
    const store = new MemoryStore();
    for (const record of accepted) {
      const level = candidateToLevel(record, makeId(record), 'E2E', 9000);
      // 正式关卡携带完整出身证据。
      expect(level.provenance).toMatchObject({
        seed: 'e2e',
        minPushThreshold: 2,
        algorithmVersion: ALGORITHM_VERSION,
      });
      await store.putLevel(level);
      // 用引擎从初态逐格回放求解计划，必须通关且推动数等于证明的最少推动。
      const final = replayWithEngine(level, record.solve.steps);
      expect(final.won).toBe(true);
      expect(countPushes(final)).toBe(record.solve.minPushes);
      expect(record.solve.minPushes!).toBeGreaterThanOrEqual(2);
    }
    expect((await store.listLevels()).length).toBe(accepted.length);
  });

  it('复跑同种子同参数得到相同 dedupKey 序列，证明可复现可解释', () => {
    const opts = baseOpts(FOUR_GOAL_ROOM, { seed: 'repro' });
    const r1 = generateCandidates(opts);
    const r2 = generateCandidates(opts);
    expect(r2.candidates.map((c) => c.dedupKey)).toEqual(r1.candidates.map((c) => c.dedupKey));
    expect(r2.candidates.map((c) => c.solve.minPushes)).toEqual(
      r1.candidates.map((c) => c.solve.minPushes),
    );
  });
});

const makeId = (record: { provenance: { attemptIndex: number; strategy: string } }): string =>
  `lv_${record.provenance.strategy}_${record.provenance.attemptIndex}`;
