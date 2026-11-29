import { describe, expect, it } from 'vitest';
import { boardToLevel, createBoard, applyTool, validateBoard, padWalls, parseAscii } from '../editor';
import type { EditorTool } from '../types';
import type { Pos } from '../dirs';

const place = (board: ReturnType<typeof createBoard>, x: number, y: number, tool: EditorTool) =>
  applyTool(board, { x, y } as Pos, tool);

describe('编辑器校验与外围补墙', () => {
  it('唯一玩家、箱与目标等数且至少各一才通过', () => {
    let b = createBoard(6, 5);
    expect(validateBoard(b).ok).toBe(false); // 无玩家/箱/目标
    b = place(b, 1, 2, 'player');
    b = place(b, 2, 2, 'box');
    expect(validateBoard(b).ok).toBe(false); // 缺目标
    b = place(b, 4, 2, 'goal');
    expect(validateBoard(b).ok).toBe(true);
    b = place(b, 3, 3, 'box');
    expect(validateBoard(b).ok).toBe(false); // 箱比目标多
  });

  it('玩家全局唯一：再次放置会移走旧玩家', () => {
    let b = createBoard(5, 5);
    b = place(b, 1, 1, 'player');
    b = place(b, 3, 3, 'player');
    expect(b.cells.filter((c) => c.player)).toHaveLength(1);
    expect(b.cells[3 * 5 + 3].player).toBe(true);
  });

  it('实体不能放在墙上，放墙会清掉该格实体', () => {
    let b = createBoard(5, 5);
    b = place(b, 2, 2, 'goal');
    b = place(b, 2, 2, 'wall');
    expect(b.cells[2 * 5 + 2].goal).toBe(false);
    // 在墙上放实体被拒绝
    const after = place(b, 2, 2, 'box');
    expect(after.cells[2 * 5 + 2].box).toBe(false);
  });

  it('外围统一补墙：尺寸 +2，外圈全墙，内容向内平移', () => {
    let b = createBoard(3, 3);
    b = place(b, 1, 1, 'player');
    const padded = padWalls(b);
    expect(padded.width).toBe(5);
    expect(padded.height).toBe(5);
    for (let i = 0; i < padded.width * padded.height; i += 1) {
      const x = i % padded.width;
      const y = Math.floor(i / padded.width);
      if (x === 0 || y === 0 || x === 4 || y === 4) {
        expect(padded.cells[i].wall).toBe(true);
      }
    }
    expect(padded.cells[2 * 5 + 2].player).toBe(true);
  });

  it('提交的 LevelData 目标可与玩家/箱子同格且分层独立', () => {
    const b = parseAscii(['#####', '#@$.#', '#####']);
    const v = validateBoard(b);
    expect(v.ok).toBe(true);
    const lv = boardToLevel(b, 't');
    expect(lv.base.some((c) => c === 'floor')).toBe(true);
    // 补墙后原行平移到 (x+1, y+1)
    expect(lv.goals).toContainEqual({ x: 4, y: 2 });
    expect(lv.boxes).toContainEqual({ x: 3, y: 2 });
    expect(lv.player).toEqual({ x: 2, y: 2 });
  });
});
