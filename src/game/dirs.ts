/** 基础坐标与方向定义。 */

export interface Pos {
  x: number;
  y: number;
}

export type Dir = 'up' | 'down' | 'left' | 'right';

export const DIR_VECTORS: Record<Dir, Pos> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

export const DIR_LIST: Dir[] = ['up', 'down', 'left', 'right'];

export const OPPOSITE: Record<Dir, Dir> = {
  up: 'down',
  down: 'up',
  left: 'right',
  right: 'left',
};

/** 键盘按键到方向的映射（方向键 + WASD）。 */
export const KEY_TO_DIR: Record<string, Dir> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  w: 'up',
  s: 'down',
  a: 'left',
  d: 'right',
  W: 'up',
  S: 'down',
  A: 'left',
  D: 'right',
};

export const posEqual = (a: Pos, b: Pos): boolean => a.x === b.x && a.y === b.y;

export const posToIdx = (p: Pos, width: number): number => p.y * width + p.x;

export const idxToPos = (idx: number, width: number): Pos => ({
  x: idx % width,
  y: Math.floor(idx / width),
});

export const addDir = (p: Pos, dir: Dir): Pos => {
  const v = DIR_VECTORS[dir];
  return { x: p.x + v.x, y: p.y + v.y };
};
