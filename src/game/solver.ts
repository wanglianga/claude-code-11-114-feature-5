import type { LevelData, PushStep, SolveResult } from './types';
import { DIR_VECTORS, addDir, posEqual, posToIdx, type Dir, type Pos } from './dirs';
import { findWalkPath, isCornerDeadlock, reachableRegion } from './board';

/**
 * 最少推动求解器。
 *
 * 状态组织（题目允许的第二种方案）：
 *   状态 = 箱子布局（排序后的箱格下标）+ 玩家可达区域编号（区域内最小格子下标）。
 *   同一箱位布局下，玩家可达区域内任意格子都能靠四向空走互相到达，因此把这些
 *   玩家位置合并为一个状态；绝不无条件合并所有玩家位置——不同可达区域仍是不同状态。
 *
 * 搜索边只在“推箱”时产生，因此 BFS 的层数就是推动次数，首个解即最少推动解；
 * 空走不计入优化目标，只在重建解时按当时的可达区域还原出实际行走路线。
 */

interface SearchNode {
  /** 归并后的状态键。 */
  key: string;
  boxes: Pos[];
  /** 进入该状态时玩家的实际站位（一定在本状态可达区域内）。 */
  player: Pos;
  parentKey: string | null;
  /** 从根状态到该状态经过的推动次数（BFS 层数）。 */
  depth: number;
  /** 到达该状态所用的推动；空走留待重建时填充。 */
  edge: {
    dir: Dir;
    boxIndex: number;
    playerFrom: Pos;
    playerTo: Pos;
    boxFrom: Pos;
    boxTo: Pos;
  } | null;
}

const boxesKey = (boxes: Pos[], width: number): string =>
  boxes
    .map((b) => posToIdx(b, width))
    .sort((a, b) => a - b)
    .join(',');

const stateKey = (boxes: Pos[], regionMin: number, width: number): string =>
  `${boxesKey(boxes, width)}|r${regionMin}`;

/** 部分候选评分：已上目标的箱子数（高者优），同分时由 BFS 深度（推动数）决定先后。 */
const scorePartial = (
  node: SearchNode,
  goalSet: Set<number>,
  width: number,
): number => node.boxes.reduce((n, b) => n + (goalSet.has(posToIdx(b, width)) ? 1 : 0), 0);

/**
 * 角部死锁剪枝复用 board.isCornerDeadlock，保证生成器与求解器判定一致。
 */

export interface SolveOptions {
  /** 最多展开的状态数预算；耗尽即报 budget，不宣称无解。 */
  budget?: number;
}

export const DEFAULT_BUDGET = 20000;

export const solveLevel = (level: LevelData, options: SolveOptions = {}): SolveResult => {
  const budget = options.budget ?? DEFAULT_BUDGET;
  const { base, width, height, goals, player, boxes: initBoxes } = level;
  const goalSet = new Set(goals.map((g) => posToIdx(g, width)));
  const boxIndexSet = (boxes: Pos[]): Set<number> =>
    new Set(boxes.map((b) => posToIdx(b, width)));

  const isGoalState = (boxes: Pos[]): boolean =>
    boxes.every((b) => goalSet.has(posToIdx(b, width)));

  // 开局即通关：0 次推动的最优解。
  if (isGoalState(initBoxes)) {
    return {
      status: 'solved',
      steps: [],
      minPushes: 0,
      candidate: [],
      candidatePushes: null,
      exploredStates: 0,
      budget,
      fingerprint: makeFingerprint(level),
    };
  }

  const initialRegion = reachableRegion(base, initBoxes, width, height, player);
  if (initialRegion.size === 0) {
    // 玩家被墙/箱完全困住且尚未通关：不存在任何推动，可判定无解。
    return makeResult('unsolvable', [], null, [], null, 0, budget, level);
  }
  const initialRegionMin = Math.min(...initialRegion);
  const rootKey = stateKey(initBoxes, initialRegionMin, width);
  const root: SearchNode = {
    key: rootKey,
    boxes: initBoxes.map((b) => ({ ...b })),
    player: { ...player },
    parentKey: null,
    depth: 0,
    edge: null,
  };

  const queue: SearchNode[] = [root];
  const visited = new Map<string, SearchNode>();
  visited.set(rootKey, root);
  let explored = 0;
  let goalNode: SearchNode | null = null;
  let budgetExhausted = false;
  // 预算耗尽时用于汇报的最优部分候选：先比在目标上的箱子数，再比推动次数。
  let bestPartial: SearchNode = root;
  let bestPartialScore = scorePartial(root, goalSet, width);

  while (queue.length > 0) {
    if (explored >= budget) {
      budgetExhausted = true;
      break;
    }
    const node = queue.shift()!;
    explored += 1;

    if (isGoalState(node.boxes)) {
      goalNode = node;
      break;
    }

    const region = reachableRegion(base, node.boxes, width, height, node.player);
    const occupied = boxIndexSet(node.boxes);

    const nodeScore = scorePartial(node, goalSet, width);
    if (nodeScore > bestPartialScore) {
      bestPartialScore = nodeScore;
      bestPartial = node;
    }

    for (let bi = 0; bi < node.boxes.length; bi += 1) {
      const box = node.boxes[bi];
      for (const dir of ['up', 'down', 'left', 'right'] as Dir[]) {
        const v = DIR_VECTORS[dir];
        // 玩家站位：箱子反方向一格，必须在可达区域内（证明玩家能绕到箱后）。
        const stand: Pos = { x: box.x - v.x, y: box.y - v.y };
        if (!region.has(posToIdx(stand, width))) continue;
        // 箱子落点：必须是可走格且没有其他箱子（不连推）。
        const beyond: Pos = addDir(box, dir);
        if (beyond.x < 0 || beyond.y < 0 || beyond.x >= width || beyond.y >= height) continue;
        const beyondIdx = posToIdx(beyond, width);
        if (base[beyondIdx] === 'wall' || occupied.has(beyondIdx)) continue;
        if (isCornerDeadlock(beyond, base, width, height, goalSet)) continue;

        const nextBoxes = node.boxes.map((b) => ({ ...b }));
        nextBoxes[bi] = beyond;
        // 推动后玩家站到箱子原位，从该位置重新计算可达区域并归并。
        const nextRegion = reachableRegion(base, nextBoxes, width, height, box);
        if (nextRegion.size === 0) continue;
        const nextRegionMin = Math.min(...nextRegion);
        const key = stateKey(nextBoxes, nextRegionMin, width);
        if (visited.has(key)) continue;

        const next: SearchNode = {
          key,
          boxes: nextBoxes,
          player: { ...box },
          parentKey: node.key,
          depth: node.depth + 1,
          edge: {
            dir,
            boxIndex: bi,
            playerFrom: { ...node.player },
            playerTo: { ...box },
            boxFrom: { ...box },
            boxTo: { ...beyond },
          },
        };
        visited.set(key, next);
        queue.push(next);
        const nextScore = scorePartial(next, goalSet, width);
        if (nextScore > bestPartialScore) {
          bestPartialScore = nextScore;
          bestPartial = next;
        }
      }
    }
  }

  const fingerprint = makeFingerprint(level);

  if (goalNode) {
    // BFS 按推动层数展开，首个目标即最少推动；完整遍历到目标才给出最优证明。
    const steps = reconstruct(goalNode, visited, base, width, height);
    return {
      status: 'solved',
      steps,
      minPushes: steps.length,
      candidate: [],
      candidatePushes: null,
      exploredStates: explored,
      budget,
      fingerprint,
    };
  }

  if (budgetExhausted) {
    // 预算耗尽：只报未完成与候选；无候选（根状态深度为 0）也不等于无解。
    const candidate =
      bestPartial.depth > 0
        ? reconstruct(bestPartial, visited, base, width, height)
        : [];
    return {
      status: 'budget',
      steps: [],
      minPushes: null,
      candidate,
      candidatePushes: candidate.length > 0 ? candidate.length : null,
      exploredStates: explored,
      budget,
      fingerprint,
    };
  }

  // 队列自然排空仍未找到目标：所有可达状态均已证明不可通关。
  return {
    status: 'unsolvable',
    steps: [],
    minPushes: null,
    candidate: [],
    candidatePushes: null,
    exploredStates: explored,
    budget,
    fingerprint,
  };
};

/**
 * 沿父链重建推动计划，并在每个父状态的可达区域内 BFS 出真实空走路线，
 * 使回放时玩家的每一步行走都可逐格执行。
 */
const reconstruct = (
  goal: SearchNode,
  visited: Map<string, SearchNode>,
  base: LevelData['base'],
  width: number,
  height: number,
): PushStep[] => {
  const edges: SearchNode[] = [];
  let cur: SearchNode | undefined = goal;
  while (cur && cur.edge) {
    edges.push(cur);
    cur = cur.parentKey ? visited.get(cur.parentKey) : undefined;
  }
  edges.reverse();

  const steps: PushStep[] = [];
  // 从根节点的实际箱位/玩家开始，逐边重建。
  let boxes: Pos[] | null = null;
  let player: Pos | null = null;
  for (const node of edges) {
    const parent = node.parentKey ? visited.get(node.parentKey) : undefined;
    if (!parent || !node.edge) continue;
    if (boxes === null || player === null) {
      boxes = parent.boxes.map((b) => ({ ...b }));
      player = { ...parent.player };
    }
    const e = node.edge;
    const region = reachableRegion(base, boxes, width, height, player);
    const stand: Pos = {
      x: e.boxFrom.x - DIR_VECTORS[e.dir].x,
      y: e.boxFrom.y - DIR_VECTORS[e.dir].y,
    };
    const walk = findWalkPath(region, width, player, stand) ?? [];
    steps.push({
      dir: e.dir,
      boxIndex: e.boxIndex,
      walk,
      playerFrom: { ...player },
      playerTo: { ...e.playerTo },
      boxFrom: { ...e.boxFrom },
      boxTo: { ...e.boxTo },
    });
    // 推进到子状态。
    boxes = boxes.map((b, i) => (i === e.boxIndex ? { ...e.boxTo } : { ...b }));
    player = { ...e.playerTo };
  }
  return steps;
};

const makeResult = (
  status: SolveResult['status'],
  steps: PushStep[],
  minPushes: number | null,
  candidate: PushStep[],
  candidatePushes: number | null,
  exploredStates: number,
  budget: number,
  level: LevelData,
): SolveResult => ({
  status,
  steps,
  minPushes,
  candidate,
  candidatePushes,
  exploredStates,
  budget,
  fingerprint: makeFingerprint(level),
});

export const makeFingerprint = (level: LevelData): string => {
  const baseStr = level.base.map((c) => (c === 'wall' ? '#' : '.')).join('');
  const goalStr = level.goals
    .map((g) => posToIdx(g, level.width))
    .sort((a, b) => a - b)
    .join(',');
  const boxStr = level.boxes
    .map((b) => posToIdx(b, level.width))
    .sort((a, b) => a - b)
    .join(',');
  const p = posToIdx(level.player, level.width);
  return `${level.width}x${level.height};${baseStr};g${goalStr};b${boxStr};p${p}`;
};

/** 提示是否仍与当前棋盘快照一致；改墙、移箱或重开（位置变化）都会失效。 */
export const isHintFresh = (fingerprint: string, level: LevelData): boolean =>
  fingerprint === makeFingerprint(level);

/**
 * 一条提示现在能否直接执行：
 * - 必须是已完成求解（solved）；
 * - 快照指纹仍匹配当前局面；
 * - 棋盘纪元一致（重开会递增纪元，即使坐标恰好回到快照也不能执行）。
 */
export const hintIsRunnable = (
  hint: { fingerprint: string; epoch: number; status: SolveResult['status'] },
  level: LevelData,
  epoch: number,
): boolean =>
  hint.status === 'solved' &&
  hint.epoch === epoch &&
  hint.fingerprint === makeFingerprint(level);

/** 逐格展开一条推动计划为可回放的方向序列（空走 + 推动方向）。 */
export const expandStepsToDirs = (steps: PushStep[]): Dir[] => {
  const dirs: Dir[] = [];
  for (const step of steps) {
    for (let i = 0; i < step.walk.length; i += 1) {
      const prev = i === 0 ? step.playerFrom : step.walk[i - 1];
      const next = step.walk[i];
      dirs.push(dirBetween(prev, next));
    }
    dirs.push(step.dir);
  }
  return dirs;
};

const dirBetween = (from: Pos, to: Pos): Dir => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 1) return 'right';
  if (dx === -1) return 'left';
  if (dy === 1) return 'down';
  return 'up';
};

/** 校验计划与当前局面一致且可逐格执行（回放前的自检）。 */
export const verifyPlan = (
  level: Pick<LevelData, 'base' | 'width' | 'height' | 'goals'>,
  initialBoxes: Pos[],
  initialPlayer: Pos,
  steps: PushStep[],
): boolean => {
  let boxes = initialBoxes.map((b) => ({ ...b }));
  let player = { ...initialPlayer };
  for (const step of steps) {
    if (!posEqual(boxes[step.boxIndex], step.boxFrom)) return false;
    const region = reachableRegion(level.base, boxes, level.width, level.height, player);
    const stand = {
      x: step.boxFrom.x - DIR_VECTORS[step.dir].x,
      y: step.boxFrom.y - DIR_VECTORS[step.dir].y,
    };
    if (!region.has(posToIdx(stand, level.width))) return false;
    if (!posEqual(player, step.playerFrom)) return false;
    const beyond = addDir(step.boxFrom, step.dir);
    if (!posEqual(beyond, step.boxTo)) return false;
    if (level.base[posToIdx(beyond, level.width)] === 'wall') return false;
    if (boxes.some((b) => posEqual(b, beyond))) return false;
    boxes = boxes.map((b, i) => (i === step.boxIndex ? beyond : b));
    player = { ...step.boxFrom };
  }
  return boxes.every((b) => level.goals.some((g) => posEqual(g, b)));
};
