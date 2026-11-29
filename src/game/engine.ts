import type { GameState, LevelData, MoveRecord } from './types';
import { addDir, posEqual, type Dir, type Pos } from './dirs';
import { allBoxesOnGoals, hasBox, isWall } from './board';

export const initGameState = (level: LevelData): GameState => ({
  player: { ...level.player },
  boxes: level.boxes.map((b) => ({ ...b })),
  history: [],
  won: false,
});

export type MoveOutcome =
  | { ok: true; state: GameState; record: MoveRecord }
  | { ok: false; reason: 'wall' | 'blocked' };

/**
 * 执行一步四向移动：
 * - 前方是墙/出界：不可移动；
 * - 前方有箱：仅当箱后一格是可走格（非墙、无箱）时推动这一个箱；
 *   不拉箱、不连推（箱后有箱则失败）、不斜走；
 * - 目标只在底层，箱或玩家离开后目标仍然存在；
 * - 全部箱子位于目标上即通关。
 */
export const applyMove = (
  level: Pick<LevelData, 'base' | 'width' | 'height' | 'goals'>,
  state: GameState,
  dir: Dir,
): MoveOutcome => {
  if (state.won) {
    return { ok: false, reason: 'wall' };
  }
  const from: Pos = { ...state.player };
  const target = addDir(from, dir);
  if (isWall(level, target)) {
    return { ok: false, reason: 'wall' };
  }
  const boxes = state.boxes.map((b) => ({ ...b }));
  const bi = boxes.findIndex((b) => posEqual(b, target));
  let pushed = false;
  let boxIndex: number | undefined;
  let boxFrom: Pos | undefined;
  let boxTo: Pos | undefined;
  if (bi >= 0) {
    const beyond = addDir(target, dir);
    // 箱后必须是空的可走格：有墙或另一个箱都拒绝（不连推）。
    if (isWall(level, beyond) || hasBox(boxes, beyond)) {
      return { ok: false, reason: 'blocked' };
    }
    boxFrom = { ...boxes[bi] };
    boxTo = { ...beyond };
    boxes[bi] = beyond;
    pushed = true;
    boxIndex = bi;
  }
  const wonAfter = allBoxesOnGoals(boxes, level.goals);
  const record: MoveRecord = {
    dir,
    pushed,
    boxIndex,
    from,
    to: target,
    boxFrom,
    boxTo,
    wonAfter,
  };
  const next: GameState = {
    player: target,
    boxes,
    history: [...state.history, record],
    won: wonAfter,
  };
  return { ok: true, state: next, record };
};

/**
 * 撤销一步：逆序回放记录。
 * - 普通移动：玩家退回 from；
 * - 推箱移动：箱子退回 boxFrom，玩家退回 from；
 * - 通关后仍可撤销，撤销后胜利态按当前局面重新计算（撤销通关必须正确复位）。
 */
export const undoMove = (
  level: Pick<LevelData, 'goals'>,
  state: GameState,
): GameState | null => {
  const last = state.history[state.history.length - 1];
  if (!last) return null;
  const boxes = state.boxes.map((b) => ({ ...b }));
  if (last.pushed && last.boxIndex !== undefined && last.boxFrom) {
    boxes[last.boxIndex] = { ...last.boxFrom };
  }
  const won = allBoxesOnGoals(boxes, level.goals);
  return {
    player: { ...last.from },
    boxes,
    history: state.history.slice(0, -1),
    won,
  };
};

/** 重开：回到关卡初始局面，清空历史；通关态一并清除。 */
export const restartLevel = (level: LevelData): GameState => initGameState(level);

/** 推动次数统计（提示只优化推动数，空走不计）。 */
export const countPushes = (state: GameState): number =>
  state.history.filter((m) => m.pushed).length;

export const countMoves = (state: GameState): number => state.history.length;

/** 判断某步移动是否让箱子离开了目标（用于核查“离开目标”场景）。 */
export const leavesGoal = (level: Pick<LevelData, 'goals'>, record: MoveRecord): boolean => {
  if (!record.pushed || !record.boxFrom || !record.boxTo) return false;
  const fromOnGoal = level.goals.some((g) => posEqual(g, record.boxFrom!));
  const toOnGoal = level.goals.some((g) => posEqual(g, record.boxTo!));
  return fromOnGoal && !toOnGoal;
};
