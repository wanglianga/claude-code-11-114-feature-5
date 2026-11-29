import type { CellType, EditorBoard, EditorCell, EditorTool, LevelData } from './types';
import { posEqual, type Pos } from './dirs';

export const createBoard = (width: number, height: number): EditorBoard => ({
  width,
  height,
  cells: Array.from({ length: width * height }, () => ({
    wall: false,
    goal: false,
    box: false,
    player: false,
  })),
});

const idx = (p: Pos, width: number): number => p.y * width + p.x;

export const getCell = (board: EditorBoard, p: Pos): EditorCell | undefined =>
  board.cells[idx(p, board.width)];

/** 在编辑器中放置/擦除一个工具；返回新的棋盘（不可变更新）。 */
export const applyTool = (board: EditorBoard, p: Pos, tool: EditorTool): EditorBoard => {
  if (p.x < 0 || p.y < 0 || p.x >= board.width || p.y >= board.height) return board;
  const cells = board.cells.map((c) => ({ ...c }));
  const cur = cells[idx(p, board.width)];
  switch (tool) {
    case 'wall':
      cur.wall = true;
      // 墙格不允许叠加任何实体。
      cur.goal = false;
      cur.box = false;
      cur.player = false;
      break;
    case 'floor':
      cur.wall = false;
      break;
    case 'goal':
      if (cur.wall) return board;
      cur.goal = !cur.goal;
      break;
    case 'box':
      if (cur.wall) return board;
      cur.box = !cur.box;
      break;
    case 'player': {
      if (cur.wall) return board;
      const hadPlayer = cur.player;
      // 玩家全局唯一：先清除旧位置。
      cells.forEach((c) => {
        c.player = false;
      });
      cur.player = !hadPlayer;
      break;
    }
    case 'erase':
      cur.wall = false;
      cur.goal = false;
      cur.box = false;
      cur.player = false;
      break;
  }
  return { ...board, cells };
};

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

/**
 * 编辑提交校验：
 * - 唯一玩家；
 * - 箱子与目标数量相等且至少各一；
 * - 任何实体（玩家/箱/目标）都不能落在墙上。
 */
export const validateBoard = (board: EditorBoard): ValidationResult => {
  const errors: string[] = [];
  let playerCount = 0;
  let boxCount = 0;
  let goalCount = 0;
  board.cells.forEach((c) => {
    if (c.player) playerCount += 1;
    if (c.box) boxCount += 1;
    if (c.goal) goalCount += 1;
    if (c.wall && (c.player || c.box || c.goal)) {
      errors.push('墙格上存在实体（玩家/箱子/目标）');
    }
  });
  if (playerCount !== 1) errors.push(`玩家必须且只能有 1 个（当前 ${playerCount} 个）`);
  if (boxCount < 1) errors.push('至少需要 1 个箱子');
  if (goalCount < 1) errors.push('至少需要 1 个目标');
  if (boxCount !== goalCount) {
    errors.push(`箱子与目标数量必须相等（箱 ${boxCount} / 目标 ${goalCount}）`);
  }
  return { ok: errors.length === 0, errors };
};

/**
 * 外围统一补墙：在棋盘四周各加一圈墙，原有内容向内平移 (1,1)。
 * 无论作者是否画了边界，提交后的关卡都拥有封闭外墙。
 */
export const padWalls = (board: EditorBoard): EditorBoard => {
  const next = createBoard(board.width + 2, board.height + 2);
  // 外圈全部置墙。
  next.cells.forEach((c, i) => {
    const x = i % next.width;
    const y = Math.floor(i / next.width);
    if (x === 0 || y === 0 || x === next.width - 1 || y === next.height - 1) {
      c.wall = true;
    }
  });
  board.cells.forEach((c, i) => {
    const ox = i % board.width;
    const oy = Math.floor(i / board.width);
    const np = { x: ox + 1, y: oy + 1 };
    next.cells[idx(np, next.width)] = { ...c };
  });
  return next;
};

let idCounter = 0;
export const makeLevelId = (): string => {
  idCounter += 1;
  return `lv_${Date.now().toString(36)}_${idCounter}`;
};

/** 校验通过后，把编辑器棋盘转成分层 LevelData，并自动补外围墙。 */
export const boardToLevel = (
  board: EditorBoard,
  name: string,
  id = makeLevelId(),
  now = Date.now(),
): LevelData => {
  const padded = padWalls(board);
  const base: CellType[] = padded.cells.map((c) => (c.wall ? 'wall' : 'floor'));
  const goals: Pos[] = [];
  const boxes: Pos[] = [];
  let player: Pos = { x: 0, y: 0 };
  padded.cells.forEach((c, i) => {
    const p = { x: i % padded.width, y: Math.floor(i / padded.width) };
    if (c.goal) goals.push(p);
    if (c.box) boxes.push(p);
    if (c.player) player = p;
  });
  return {
    id,
    name,
    width: padded.width,
    height: padded.height,
    base,
    goals,
    player,
    boxes,
    createdAt: now,
    updatedAt: now,
  };
};

export const levelToBoard = (level: LevelData): EditorBoard => {
  const board = createBoard(level.width, level.height);
  level.base.forEach((c, i) => {
    board.cells[i].wall = c === 'wall';
  });
  level.goals.forEach((g) => {
    board.cells[idx(g, level.width)].goal = true;
  });
  level.boxes.forEach((b) => {
    board.cells[idx(b, level.width)].box = true;
  });
  board.cells[idx(level.player, level.width)].player = true;
  return board;
};

/** 编辑已有关卡时去掉提交时补的外围墙，还原作者视角的编辑盘。 */
export const stripOuterWalls = (level: LevelData): EditorBoard => {
  const padded = levelToBoard(level);
  const inner = createBoard(padded.width - 2, padded.height - 2);
  for (let y = 1; y < padded.height - 1; y += 1) {
    for (let x = 1; x < padded.width - 1; x += 1) {
      inner.cells[idx({ x: x - 1, y: y - 1 }, inner.width)] = {
        ...padded.cells[idx({ x, y }, padded.width)],
      };
    }
  }
  return inner;
};

/** 编辑盘中的预览分层（不补墙、不校验），供 Canvas 在编辑态渲染。 */
export const editorBoardToPreview = (board: EditorBoard): LevelData => {
  const base: CellType[] = board.cells.map((c) => (c.wall ? 'wall' : 'floor'));
  const goals: Pos[] = [];
  const boxes: Pos[] = [];
  let player: Pos = { x: 0, y: 0 };
  board.cells.forEach((c, i) => {
    const p = { x: i % board.width, y: Math.floor(i / board.width) };
    if (c.goal) goals.push(p);
    if (c.box) boxes.push(p);
    if (c.player) player = p;
  });
  const now = 0;
  return {
    id: 'preview',
    name: 'preview',
    width: board.width,
    height: board.height,
    base,
    goals,
    player,
    boxes,
    createdAt: now,
    updatedAt: now,
  };
};

/**
 * 经典字符格式解析，便于内置样例与测试：
 * # 墙  空格 可走格  . 目标  $ 箱  * 箱在目标上  @ 玩家  + 玩家在目标上
 */
export const parseAscii = (rows: string[]): EditorBoard => {
  const height = rows.length;
  const width = Math.max(...rows.map((r) => r.length));
  const board = createBoard(width, height);
  rows.forEach((row, y) => {
    for (let x = 0; x < width; x += 1) {
      const ch = row[x] ?? ' ';
      const cell = board.cells[idx({ x, y }, width)];
      switch (ch) {
        case '#':
          cell.wall = true;
          break;
        case '.':
          cell.goal = true;
          break;
        case '$':
          cell.box = true;
          break;
        case '*':
          cell.box = true;
          cell.goal = true;
          break;
        case '@':
          cell.player = true;
          break;
        case '+':
          cell.player = true;
          cell.goal = true;
          break;
        case ' ':
          break;
        default:
          break;
      }
    }
  });
  return board;
};

export const levelToAscii = (level: LevelData): string[] => {
  const rows: string[] = [];
  for (let y = 0; y < level.height; y += 1) {
    let row = '';
    for (let x = 0; x < level.width; x += 1) {
      const p = { x, y };
      const i = idx(p, level.width);
      const onGoal = level.goals.some((g) => posEqual(g, p));
      const onBox = level.boxes.some((b) => posEqual(b, p));
      const onPlayer = posEqual(level.player, p);
      if (level.base[i] === 'wall') {
        row += '#';
      } else if (onPlayer && onGoal) {
        row += '+';
      } else if (onPlayer) {
        row += '@';
      } else if (onBox && onGoal) {
        row += '*';
      } else if (onBox) {
        row += '$';
      } else if (onGoal) {
        row += '.';
      } else {
        row += ' ';
      }
    }
    rows.push(row);
  }
  return rows;
};
