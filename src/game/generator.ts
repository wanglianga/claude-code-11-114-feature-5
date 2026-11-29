import type {
  CandidateVerdict,
  CellType,
  EditorBoard,
  GenerateStrategy,
  LevelData,
  LevelProvenance,
  PushStep,
  SolveStatus,
} from './types';
import { DIR_VECTORS, addDir, idxToPos, posEqual, posToIdx, type Dir, type Pos } from './dirs';
import {
  allBoxesOnGoals,
  findWalkPath,
  isCornerDeadlock,
  reachableRegion,
} from './board';
import { solveLevel, verifyPlan } from './solver';
import { ALGORITHM_VERSION, Rng } from './rng';
import { padWalls } from './editor';

/**
 * 候选生成器。
 *
 * 输入是作者固定的“墙图模板”（墙 + 目标，箱子数恒等于目标数），加上种子、
 * 最少推动门槛与求解预算，产出可验证的初态候选。两条内部策略对作者暴露为同一入口：
 *
 * - reverse（倒推拉箱，创作态）：从“箱在目标上”的完成布局出发，只做可逆拉箱。
 *   每次拉箱核验三格（原箱位、原人位、后退格），后退撞墙/撞箱即拦截；构造轨迹
 *   倒序后必须逐格是合法前推。倒推只负责“高效产出有解苗子”，受完成布局可逆范围限制。
 * - random（随机抽样 + 正向验证）：直接抽箱子与玩家初态，覆盖更广，但失败率高、
 *   更费求解预算。
 *
 * 两条策略都不能自证难度：最终一律交给最少推动求解器正向求解，证明
 *   ① 合法、② 初态未完成、③ 有解、④ 最少推动达到门槛。
 * 构造步数（拉箱长度）绝不代替难度证明；预算耗尽只记“未完待验”，不宣称无解。
 */

/** 拒因码：UI 用 REJECT_REASON_LABELS 翻译为中文。 */
export type RejectReason =
  | 'already-solved' // 初态已完成
  | 'corner-deadlock' // 箱子卡非目标墙角，永不解
  | 'unsolvable' // 求解器完整探查后证明无解
  | 'below-threshold' // 长构造却有短解：最少推动低于门槛
  | 'no-reachable-push'; // 玩家可达区内没有任何可推动的箱子

export const REJECT_REASON_LABELS: Record<RejectReason, string> = {
  'already-solved': '初态已完成（0 推即通关）',
  'corner-deadlock': '角落无解：箱子卡在非目标墙角',
  unsolvable: '求解器证明无解',
  'below-threshold': '长构造却有短解：最少推动未达门槛',
  'no-reachable-push': '玩家无法接触任何箱子',
};

/** 固定墙图：墙与目标在整批候选中不变，箱子数恒等于目标数。 */
export interface WallTemplate {
  width: number;
  height: number;
  base: CellType[];
  goals: Pos[];
}

export interface GenerationOptions {
  template: WallTemplate;
  /** 字符串种子；同种子 + 同参数 + 同算法版本必须复跑同一批候选。 */
  seed: string;
  /** 最少推动门槛：求解证明的 minPushes 必须 ≥ 该值才入选。 */
  minPushThreshold: number;
  /** 求解器状态预算；耗尽的候选只记未完，不算无解。 */
  budget: number;
  strategy: GenerateStrategy;
  /** 最多评估多少个候选初态（倒推为最多收集的新状态数，抽样为抽取次数）。 */
  maxAttempts: number;
  /** 倒推拉箱的最大深度（构造步数上限，防止无限绕圈）。 */
  maxPulls: number;
  /** 时间戳由调用方传入，核心逻辑不直接读时钟，保证纯函数可测。 */
  now: number;
}

/** 一次倒推拉箱的记录（方向存的是它对应的“前推方向”，便于倒序回放）。 */
export interface ReverseMove {
  /** 该拉箱逆序后对应的前推方向。 */
  dir: Dir;
  boxIndex: number;
  /** 拉箱前的箱位（原前箱）。 */
  boxBefore: Pos;
  /** 拉箱后的箱位（= 拉箱前玩家的站位，原站位）。 */
  boxAfter: Pos;
  /** 拉箱前玩家位。 */
  playerBefore: Pos;
  /** 玩家后退到的空格（后退格）。 */
  playerAfter: Pos;
}

export interface CandidateSolveEvidence {
  status: SolveStatus;
  minPushes: number | null;
  candidatePushes: number | null;
  exploredStates: number;
  budget: number;
  /** solved 时为完整最少推动计划，可直接回放；其余情况为空。 */
  steps: PushStep[];
}

export interface CandidateRecord {
  verdict: CandidateVerdict;
  /** 可验证初态（保存时再挂 provenance 与正式 id）。 */
  level: LevelData;
  /** 出身证据，随正式关卡保存，支撑同种子复跑解释。 */
  provenance: LevelProvenance;
  /** 墙+目标+箱布局+玩家可达区指纹，空走换起点不会产生新键。 */
  dedupKey: string;
  rejectReason?: RejectReason;
  /** 倒推构造长度（随机抽样为 0）；仅作过程信息，不是难度证明。 */
  constructedPushes: number;
  solve: CandidateSolveEvidence;
  /** 倒推策略的拉箱轨迹，用于解释构造与正向回放核验。 */
  reverseTrace?: ReverseMove[];
}

export interface StrategyStats {
  strategy: GenerateStrategy;
  /** 实际评估的候选数（不含去重跳过与非法拉箱）。 */
  attempts: number;
  accepted: number;
  rejected: number;
  pending: number;
  /** 按墙/目标/箱/可达区去重命中的次数（空走换起点不算新关）。 */
  duplicates: number;
  /** 倒推时后退格撞墙/出界/撞箱的拦截次数。 */
  reverseWallBlocked: number;
  /** 倒推时箱被拉进非目标墙角的拦截次数。 */
  reverseCornerBlocked: number;
  rejectCounts: Record<RejectReason, number>;
  elapsedMs: number;
}

export interface GenerationReport {
  algorithmVersion: string;
  params: GenerationOptions;
  templateValid: boolean;
  templateErrors: string[];
  candidates: CandidateRecord[];
  stats: StrategyStats;
}

const emptyRejectCounts = (): Record<RejectReason, number> => ({
  'already-solved': 0,
  'corner-deadlock': 0,
  unsolvable: 0,
  'below-threshold': 0,
  'no-reachable-push': 0,
});

/** 模板校验：目标合法且数量为正，目标都在可走格上，可走格容得下等数箱子与一个玩家。 */
export const validateTemplate = (template: WallTemplate): string[] => {
  const errors: string[] = [];
  const { width, height, base, goals } = template;
  if (width < 3 || height < 3) errors.push('墙图尺寸至少为 3×3');
  if (base.length !== width * height) errors.push('base 长度与尺寸不一致');
  if (goals.length === 0) {
    errors.push('至少需要 1 个目标（箱子数恒等于目标数）');
  }
  const goalIdx = new Set<number>();
  for (const g of goals) {
    if (g.x < 0 || g.y < 0 || g.x >= width || g.y >= height) {
      errors.push(`目标 (${g.x},${g.y}) 越界`);
      continue;
    }
    const i = posToIdx(g, width);
    if (base[i] === 'wall') errors.push(`目标 (${g.x},${g.y}) 落在墙上`);
    if (goalIdx.has(i)) errors.push(`目标 (${g.x},${g.y}) 重复`);
    goalIdx.add(i);
  }
  const floorCount = base.filter((c) => c === 'floor').length;
  if (floorCount < goals.length + 1) {
    errors.push('可走格不足：至少要容纳等数箱子与 1 个玩家');
  }
  return errors;
};

/** 作者编辑盘（仅墙/目标）→ 补外围墙后的固定墙图模板，箱与玩家不在模板内。 */
export const editorBoardToTemplate = (board: EditorBoard): WallTemplate => {
  const padded = padWalls(board);
  const base: CellType[] = padded.cells.map((c) => (c.wall ? 'wall' : 'floor'));
  const goals: Pos[] = [];
  padded.cells.forEach((c, i) => {
    if (c.goal) goals.push({ x: i % padded.width, y: Math.floor(i / padded.width) });
  });
  return { width: padded.width, height: padded.height, base, goals };
};

/** 从已有关卡提取墙图（去掉箱与玩家，保留墙与目标），用于“用当前墙图生成”。 */
export const levelToTemplate = (level: LevelData): WallTemplate => ({
  width: level.width,
  height: level.height,
  base: level.base.slice(),
  goals: level.goals.map((g) => ({ ...g })),
});

/**
 * 去重指纹：墙、目标、排序箱位 + 玩家可达区编号（区域内最小格下标）。
 * 同一箱位布局下仅玩家空走到区域内另一格，键不变，不算新关。
 */
export const candidateDedupKey = (level: LevelData): string => {
  const { base, width, height, goals, boxes, player } = level;
  const baseStr = base.map((c) => (c === 'wall' ? '#' : '.')).join('');
  const goalStr = goals.map((g) => posToIdx(g, width)).sort((a, b) => a - b).join(',');
  const boxStr = boxes.map((b) => posToIdx(b, width)).sort((a, b) => a - b).join(',');
  const region = reachableRegion(base, boxes, width, height, player);
  const regionMin = region.size > 0 ? Math.min(...region) : posToIdx(player, width);
  return `${width}x${height};w${baseStr};g${goalStr};b${boxStr};r${regionMin}`;
};

const makeCandidateLevel = (
  template: WallTemplate,
  boxes: Pos[],
  player: Pos,
  attemptIndex: number,
  now: number,
): LevelData => ({
  id: `cand_${attemptIndex}`,
  name: `候选 ${attemptIndex + 1}`,
  width: template.width,
  height: template.height,
  base: template.base.slice(),
  goals: template.goals.map((g) => ({ ...g })),
  player: { ...player },
  boxes: boxes.map((b) => ({ ...b })),
  createdAt: now,
  updatedAt: now,
});

export type ReversePullCheck =
  | { ok: true; boxAfter: Pos; playerAfter: Pos }
  | { ok: false; reason: 'stand-unreachable' | 'back-blocked' };

/**
 * 倒推单步合法性（三格核验）。
 * 给定当前箱位与玩家可达区，尝试以“前推方向 f”做逆拉箱：
 * - 原箱位 boxBefore 必须有箱；
 * - 原站位 boxAfter = boxBefore − f 必须在玩家可达区内（玩家能走到，且是可走格、无箱）；
 * - 后退格 playerAfter = boxBefore − 2f 必须是界内可走格且无箱，否则即“后退撞墙”。
 */
export const checkReversePull = (
  template: WallTemplate,
  boxes: Pos[],
  region: Set<number>,
  boxIndex: number,
  dir: Dir,
): ReversePullCheck => {
  const { base, width, height } = template;
  const v = DIR_VECTORS[dir];
  const boxBefore = boxes[boxIndex];
  const boxAfter: Pos = { x: boxBefore.x - v.x, y: boxBefore.y - v.y };
  const playerAfter: Pos = { x: boxBefore.x - v.x * 2, y: boxBefore.y - v.y * 2 };
  // 原站位：玩家必须能走到箱后这一格。
  if (!region.has(posToIdx(boxAfter, width))) {
    return { ok: false, reason: 'stand-unreachable' };
  }
  // 后退格：界内、可走、无箱；不满足即后退撞墙/出界/撞箱。
  if (
    playerAfter.x < 0 ||
    playerAfter.y < 0 ||
    playerAfter.x >= width ||
    playerAfter.y >= height ||
    base[posToIdx(playerAfter, width)] === 'wall' ||
    boxes.some((b) => posEqual(b, playerAfter))
  ) {
    return { ok: false, reason: 'back-blocked' };
  }
  return { ok: true, boxAfter, playerAfter };
};

interface ReverseNode {
  boxes: Pos[];
  player: Pos;
  depth: number;
  trace: ReverseMove[];
}

/**
 * 倒推搜索：从完成布局（每箱压一个目标）出发做可逆拉箱，迭代 DFS + 状态去重防绕圈。
 * 展开顺序由种子 RNG 洗牌，保证同种子同序列；每个新状态（深度 ≥1）产出一个候选。
 */
const collectReverseStates = (
  options: GenerationOptions,
  rng: Rng,
  onCandidate: (boxes: Pos[], player: Pos, depth: number, trace: ReverseMove[]) => void,
  stats: StrategyStats,
): void => {
  const { template, maxAttempts, maxPulls } = options;
  const { base, width, height, goals } = template;
  const goalSet = new Set(goals.map((g) => posToIdx(g, width)));

  // 完成布局：目标数组顺序即箱子顺序；玩家从非箱可走格中按种子抽取。
  const rootBoxes = goals.map((g) => ({ ...g }));
  const freeCells = template.base
    .map((c, i) => (c === 'floor' ? idxToPos(i, width) : null))
    .filter((p): p is Pos => p !== null && !rootBoxes.some((b) => posEqual(b, p)));
  const rootPlayer = rng.pick(freeCells);

  const root: ReverseNode = { boxes: rootBoxes, player: rootPlayer, depth: 0, trace: [] };
  const stateKey = (boxes: Pos[], player: Pos): string => {
    const region = reachableRegion(base, boxes, width, height, player);
    const regionMin = region.size > 0 ? Math.min(...region) : posToIdx(player, width);
    return `${boxes.map((b) => posToIdx(b, width)).sort((a, b) => a - b).join(',')}|r${regionMin}`;
  };
  const visited = new Set<string>([stateKey(root.boxes, root.player)]);
  const stack: ReverseNode[] = [root];
  let collected = 0;

  while (stack.length > 0 && collected < maxAttempts) {
    const node = stack.pop()!;
    if (node.depth >= maxPulls) continue;
    const region = reachableRegion(base, node.boxes, width, height, node.player);
    if (region.size === 0) continue;

    // 种子驱动的展开顺序：箱序与方向序都经同一 RNG 洗牌。
    const boxOrder = rng.shuffle(node.boxes.map((_, i) => i));
    const dirOrder = rng.shuffle(['up', 'down', 'left', 'right'] as Dir[]);
    const nextNodes: ReverseNode[] = [];

    for (const bi of boxOrder) {
      for (const dir of dirOrder) {
        const pull = checkReversePull(template, node.boxes, region, bi, dir);
        if (!pull.ok) {
          // 仅后退格撞墙/出界/撞箱计入“后退撞墙”；站位不可达只是该方向本就不可拉。
          if (pull.reason === 'back-blocked') stats.reverseWallBlocked += 1;
          continue;
        }
        // 拉进非目标墙角意味着前推时该箱永远推不出来，直接拦截。
        if (isCornerDeadlock(pull.boxAfter, base, width, height, goalSet)) {
          stats.reverseCornerBlocked += 1;
          continue;
        }
        const nextBoxes = node.boxes.map((b) => ({ ...b }));
        const move: ReverseMove = {
          dir,
          boxIndex: bi,
          boxBefore: { ...node.boxes[bi] },
          boxAfter: { ...pull.boxAfter },
          playerBefore: { ...node.player },
          playerAfter: { ...pull.playerAfter },
        };
        nextBoxes[bi] = { ...pull.boxAfter };
        const key = stateKey(nextBoxes, pull.playerAfter);
        if (visited.has(key)) continue; // 绕圈：回到已见状态，不重复产出
        visited.add(key);
        nextNodes.push({
          boxes: nextBoxes,
          player: { ...pull.playerAfter },
          depth: node.depth + 1,
          trace: [...node.trace, move],
        });
      }
    }
    // 栈是 LIFO，反转后保持 RNG 决定的展开顺序。
    for (const n of nextNodes.reverse()) {
      stack.push(n);
      collected += 1;
      onCandidate(n.boxes, n.player, n.depth, n.trace);
      if (collected >= maxAttempts) break;
    }
  }
};

/** 随机抽样：在可走格上无放回抽等数箱子，再抽一个不重叠的玩家位。 */
const sampleRandomLayout = (
  template: WallTemplate,
  rng: Rng,
): { boxes: Pos[]; player: Pos } => {
  const { base, width, goals } = template;
  const floors = base
    .map((c, i) => (c === 'floor' ? idxToPos(i, width) : null))
    .filter((p): p is Pos => p !== null);
  const boxes = rng.sample(floors, goals.length);
  const remaining = floors.filter((p) => !boxes.some((b) => posEqual(b, p)));
  const player = rng.pick(remaining);
  return { boxes, player };
};

/**
 * 把倒推轨迹倒序重建成“前推计划”，并逐格核验每一步都是合法前推：
 * 玩家能空走到箱后、箱落点是可走空格；最终必须全部上目标。
 * 任一步不合法返回 null（理论上不会发生，作为构造自检兜底）。
 */
export const buildForwardPlan = (
  level: LevelData,
  reverseTrace: ReverseMove[],
): PushStep[] | null => {
  const { base, width, height, goals } = level;
  let boxes = level.boxes.map((b) => ({ ...b }));
  let player = { ...level.player };
  const forward = [...reverseTrace].reverse();
  const steps: PushStep[] = [];
  for (const move of forward) {
    const box = boxes[move.boxIndex];
    if (!box) return null;
    const v = DIR_VECTORS[move.dir];
    const stand: Pos = { x: box.x - v.x, y: box.y - v.y };
    const region = reachableRegion(base, boxes, width, height, player);
    if (!region.has(posToIdx(stand, width))) return null;
    const beyond = addDir(box, move.dir);
    if (beyond.x < 0 || beyond.y < 0 || beyond.x >= width || beyond.y >= height) return null;
    if (base[posToIdx(beyond, width)] === 'wall') return null;
    if (boxes.some((b) => posEqual(b, beyond))) return null;
    const walk = findWalkPath(region, width, player, stand);
    if (walk === null) return null;
    steps.push({
      dir: move.dir,
      boxIndex: move.boxIndex,
      walk,
      playerFrom: { ...player },
      playerTo: { ...box },
      boxFrom: { ...box },
      boxTo: { ...beyond },
    });
    boxes = boxes.map((b, i) => (i === move.boxIndex ? { ...beyond } : { ...b }));
    player = { ...box };
  }
  if (!allBoxesOnGoals(boxes, goals)) return null;
  return steps;
};

/** 候选是否满足“作者确认且证据齐”的保存前提。 */
export const isCandidateAcceptable = (record: CandidateRecord): boolean =>
  record.verdict === 'accepted' &&
  record.solve.status === 'solved' &&
  record.solve.steps.length > 0 &&
  record.solve.minPushes !== null &&
  record.solve.minPushes >= record.provenance.minPushThreshold;

/**
 * 初态预检（不调用求解器）：已完成 / 角落无解 / 玩家接触不到任何箱子。
 * 通过返回 null；同时供生成管线与界面提示复用，保证拦截口径一致。
 */
export const precheckCandidate = (level: LevelData): RejectReason | null => {
  const goalSet = new Set(level.goals.map((g) => posToIdx(g, level.width)));
  if (allBoxesOnGoals(level.boxes, level.goals)) return 'already-solved';
  const cornered = level.boxes.some((b) =>
    isCornerDeadlock(b, level.base, level.width, level.height, goalSet),
  );
  if (cornered) return 'corner-deadlock';
  const region = reachableRegion(
    level.base,
    level.boxes,
    level.width,
    level.height,
    level.player,
  );
  const canReachPush = level.boxes.some((box) =>
    (['up', 'down', 'left', 'right'] as Dir[]).some((d) =>
      region.has(
        posToIdx({ x: box.x - DIR_VECTORS[d].x, y: box.y - DIR_VECTORS[d].y }, level.width),
      ),
    ),
  );
  if (!canReachPush) return 'no-reachable-push';
  return null;
};

/** 把已接受候选转为正式关卡（挂出身证据与正式 id/名称）。 */
export const candidateToLevel = (
  record: CandidateRecord,
  id: string,
  name: string,
  now: number,
): LevelData => {
  if (!isCandidateAcceptable(record)) {
    throw new Error('候选证据不足或未达门槛，不能进入正式列表');
  }
  return {
    ...record.level,
    id,
    name,
    provenance: { ...record.provenance },
    createdAt: now,
    updatedAt: now,
  };
};

/** 单个初态的统一验证管线：预检 → 去重 → 正向求解 → 门槛证明。 */
const evaluate = (
  options: GenerationOptions,
  level: LevelData,
  attemptIndex: number,
  constructedPushes: number,
  reverseTrace: ReverseMove[] | undefined,
  seen: Set<string>,
  stats: StrategyStats,
): CandidateRecord | null => {
  const { seed, minPushThreshold, budget, strategy } = options;
  const provenance: LevelProvenance = {
    strategy,
    seed,
    algorithmVersion: ALGORITHM_VERSION,
    minPushThreshold,
    budget,
    attemptIndex,
    constructedPushes,
  };

  const dedupKey = candidateDedupKey(level);
  if (seen.has(dedupKey)) {
    stats.duplicates += 1;
    return null;
  }
  seen.add(dedupKey);
  stats.attempts += 1;

  const baseRecord = (
    verdict: CandidateVerdict,
    rejectReason: RejectReason | undefined,
    solve: CandidateSolveEvidence,
  ): CandidateRecord => ({
    verdict,
    level,
    provenance,
    dedupKey,
    rejectReason,
    constructedPushes,
    solve,
    reverseTrace,
  });
  const noSolve = (status: SolveStatus): CandidateSolveEvidence => ({
    status,
    minPushes: null,
    candidatePushes: null,
    exploredStates: 0,
    budget,
    steps: [],
  });
  const alreadySolvedEvidence: CandidateSolveEvidence = {
    status: 'solved',
    minPushes: 0,
    candidatePushes: null,
    exploredStates: 0,
    budget,
    steps: [],
  };

  // 预检拦截：初态已完成 / 角落无解 / 玩家接触不到箱子（口径同 precheckCandidate）。
  const precheck = precheckCandidate(level);
  if (precheck) {
    stats.rejected += 1;
    stats.rejectCounts[precheck] += 1;
    const evidence =
      precheck === 'already-solved' ? alreadySolvedEvidence : noSolve('unsolvable');
    return baseRecord('rejected', precheck, evidence);
  }

  // 倒推来源：先做构造自检（轨迹倒序必须逐格合法前推并通关），再交求解器独立证明。
  if (reverseTrace && reverseTrace.length > 0) {
    const plan = buildForwardPlan(level, reverseTrace);
    if (plan === null || !verifyPlan(level, level.boxes, level.player, plan)) {
      stats.rejected += 1;
      stats.rejectCounts.unsolvable += 1;
      return baseRecord('rejected', 'unsolvable', noSolve('unsolvable'));
    }
  }

  // 最终证据：提示求解器正向求解并证明最少推动。
  const result = solveLevel(level, { budget });
  const evidence: CandidateSolveEvidence = {
    status: result.status,
    minPushes: result.minPushes,
    candidatePushes: result.candidatePushes,
    exploredStates: result.exploredStates,
    budget: result.budget,
    steps: result.steps,
  };

  if (result.status === 'budget') {
    // 预算尽：只显示未完数，待验，不宣称无解，也不入选。
    stats.pending += 1;
    return baseRecord('pending', undefined, evidence);
  }
  if (result.status === 'unsolvable') {
    stats.rejected += 1;
    stats.rejectCounts.unsolvable += 1;
    return baseRecord('rejected', 'unsolvable', evidence);
  }
  // solved：再做一次计划自检，且最少推动必须达到门槛（拦截“长构造却有短解”）。
  const planOk =
    result.steps.length > 0 && verifyPlan(level, level.boxes, level.player, result.steps);
  if (!planOk || result.minPushes === null) {
    stats.rejected += 1;
    stats.rejectCounts.unsolvable += 1;
    return baseRecord('rejected', 'unsolvable', evidence);
  }
  if (result.minPushes < minPushThreshold) {
    stats.rejected += 1;
    stats.rejectCounts['below-threshold'] += 1;
    return baseRecord('rejected', 'below-threshold', evidence);
  }
  stats.accepted += 1;
  return baseRecord('accepted', undefined, evidence);
};

/** 候选生成入口：按 options.strategy 跑一批候选并返回完整报告（含拒因与工作量）。 */
export const generateCandidates = (options: GenerationOptions): GenerationReport => {
  const startedAt = options.now;
  const templateErrors = validateTemplate(options.template);
  const stats: StrategyStats = {
    strategy: options.strategy,
    attempts: 0,
    accepted: 0,
    rejected: 0,
    pending: 0,
    duplicates: 0,
    reverseWallBlocked: 0,
    reverseCornerBlocked: 0,
    rejectCounts: emptyRejectCounts(),
    elapsedMs: 0,
  };
  if (templateErrors.length > 0) {
    return {
      algorithmVersion: ALGORITHM_VERSION,
      params: options,
      templateValid: false,
      templateErrors,
      candidates: [],
      stats,
    };
  }

  const rng = new Rng(`${options.seed}::${options.strategy}::${ALGORITHM_VERSION}`);
  const seen = new Set<string>();
  const candidates: CandidateRecord[] = [];
  let attemptIndex = 0;

  const pushCandidate = (
    boxes: Pos[],
    player: Pos,
    constructedPushes: number,
    trace: ReverseMove[] | undefined,
  ): void => {
    const level = makeCandidateLevel(
      options.template,
      boxes,
      player,
      attemptIndex,
      options.now,
    );
    attemptIndex += 1;
    const record = evaluate(
      options,
      level,
      attemptIndex - 1,
      constructedPushes,
      trace,
      seen,
      stats,
    );
    if (record) candidates.push(record);
  };

  if (options.strategy === 'reverse') {
    collectReverseStates(options, rng, (boxes, player, depth, trace) => {
      pushCandidate(boxes, player, depth, trace);
    }, stats);
  } else {
    for (let i = 0; i < options.maxAttempts; i += 1) {
      const { boxes, player } = sampleRandomLayout(options.template, rng);
      pushCandidate(boxes, player, 0, undefined);
    }
  }

  stats.elapsedMs = 0; // 纯逻辑层不读时钟；UI 层在外围填实际耗时。
  return {
    algorithmVersion: ALGORITHM_VERSION,
    params: { ...options, now: startedAt },
    templateValid: true,
    templateErrors: [],
    candidates,
    stats,
  };
};
