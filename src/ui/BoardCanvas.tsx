import { useEffect, useRef } from 'react';
import type { EditorBoard, GameState, LevelData } from '../game/types';
import { posToIdx, type Pos } from '../game/dirs';
import { isGoal } from '../game/board';

export type BoardMode = 'edit' | 'play';

interface BoardCanvasProps {
  mode: BoardMode;
  level: LevelData;
  state: GameState | null;
  editorBoard: EditorBoard | null;
  highlight?: Set<number> | null;
  onCellClick?: (p: Pos) => void;
  onCellDrag?: (p: Pos) => void;
}

const COLORS = {
  bg: '#1b2330',
  floor: '#2b3648',
  floorAlt: '#2f3b50',
  wall: '#5a6b85',
  wallTop: '#7488a6',
  goal: '#f2c14e',
  box: '#c98a4b',
  boxOnGoal: '#4caf7d',
  player: '#5db4f5',
  playerOnGoal: '#7cc7ff',
  grid: 'rgba(255,255,255,0.05)',
  highlight: 'rgba(93,180,245,0.14)',
};

/**
 * Canvas 分层渲染：底层墙/可走格与目标，占用层箱子与玩家。
 * 目标与玩家/箱子同格时叠加描边，箱移走后目标依然画在底层。
 */
export function BoardCanvas(props: BoardCanvasProps) {
  const { mode, level, state, editorBoard, highlight, onCellClick, onCellDrag } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = level.width;
    const height = level.height;
    const maxCssWidth = 640;
    const cell = Math.max(
      24,
      Math.floor(Math.min(maxCssWidth, 640) / Math.max(width, height)),
    );
    const dpr = window.devicePixelRatio || 1;
    canvas.width = cell * width * dpr;
    canvas.height = cell * height * dpr;
    canvas.style.width = `${cell * width}px`;
    canvas.style.height = `${cell * height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, cell * width, cell * height);

    const boxes = state ? state.boxes : level.boxes;
    const player = state ? state.player : level.player;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const p: Pos = { x, y };
        const i = posToIdx(p, width);
        const px = x * cell;
        const py = y * cell;

        const isWallCell = level.base[i] === 'wall';
        ctx.fillStyle = isWallCell
          ? COLORS.wall
          : (x + y) % 2 === 0
            ? COLORS.floor
            : COLORS.floorAlt;
        ctx.fillRect(px, py, cell, cell);
        ctx.strokeStyle = COLORS.grid;
        ctx.strokeRect(px + 0.5, py + 0.5, cell - 1, cell - 1);

        if (isWallCell) {
          ctx.fillStyle = COLORS.wallTop;
          ctx.fillRect(px + 3, py + 3, cell - 6, Math.max(3, cell * 0.18));
        }

        // 编辑器中的编辑态标记（未提交分层前）。
        if (mode === 'edit' && editorBoard) {
          const ec = editorBoard.cells[i];
          if (ec.goal) drawGoal(ctx, px, py, cell);
          if (ec.box) drawBox(ctx, px, py, cell, ec.goal);
          if (ec.player) drawPlayer(ctx, px, py, cell, ec.goal);
          continue;
        }

        if (highlight?.has(i)) {
          ctx.fillStyle = COLORS.highlight;
          ctx.fillRect(px, py, cell, cell);
        }

        if (!isWallCell && isGoal(level, p)) {
          drawGoal(ctx, px, py, cell);
        }
      }
    }

    if (mode !== 'edit') {
      boxes.forEach((b) => {
        drawBox(ctx, b.x * cell, b.y * cell, cell, isGoal(level, b));
      });
      drawPlayer(
        ctx,
        player.x * cell,
        player.y * cell,
        cell,
        isGoal(level, player),
      );
    }
  }, [mode, level, state, editorBoard, highlight]);

  const eventToPos = (ev: React.PointerEvent<HTMLCanvasElement>): Pos | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const cell = rect.width / level.width;
    const x = Math.floor((ev.clientX - rect.left) / cell);
    const y = Math.floor((ev.clientY - rect.top) / cell);
    if (x < 0 || y < 0 || x >= level.width || y >= level.height) return null;
    return { x, y };
  };

  return (
    <canvas
      ref={canvasRef}
      className={`board-canvas ${mode}`}
      onPointerDown={(ev) => {
        const p = eventToPos(ev);
        if (!p) return;
        dragRef.current = true;
        ev.currentTarget.setPointerCapture(ev.pointerId);
        onCellClick?.(p);
      }}
      onPointerMove={(ev) => {
        if (!dragRef.current) return;
        const p = eventToPos(ev);
        if (p) onCellDrag?.(p);
      }}
      onPointerUp={() => {
        dragRef.current = false;
      }}
      role="grid"
      aria-label="推箱子棋盘"
    />
  );
}

const drawGoal = (ctx: CanvasRenderingContext2D, px: number, py: number, cell: number) => {
  const cx = px + cell / 2;
  const cy = py + cell / 2;
  const r = cell * 0.22;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = COLORS.goal;
  ctx.fillRect(-r, -r, r * 2, r * 2);
  ctx.restore();
};

const drawBox = (
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  cell: number,
  onGoal: boolean,
) => {
  const pad = cell * 0.14;
  ctx.fillStyle = onGoal ? COLORS.boxOnGoal : COLORS.box;
  ctx.fillRect(px + pad, py + pad, cell - pad * 2, cell - pad * 2);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(px + pad, py + pad, cell - pad * 2, cell - pad * 2);
  ctx.beginPath();
  ctx.moveTo(px + pad, py + pad);
  ctx.lineTo(px + cell - pad, py + cell - pad);
  ctx.moveTo(px + cell - pad, py + pad);
  ctx.lineTo(px + pad, py + cell - pad);
  ctx.stroke();
  if (onGoal) {
    ctx.fillStyle = '#0f2e20';
    ctx.font = `bold ${Math.floor(cell * 0.4)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('✓', px + cell / 2, py + cell / 2 + 1);
  }
};

const drawPlayer = (
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  cell: number,
  onGoal: boolean,
) => {
  const cx = px + cell / 2;
  const cy = py + cell / 2;
  ctx.beginPath();
  ctx.arc(cx, cy, cell * 0.3, 0, Math.PI * 2);
  ctx.fillStyle = onGoal ? COLORS.playerOnGoal : COLORS.player;
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 2;
  ctx.stroke();
  // 朝向小指示。
  ctx.fillStyle = '#10314f';
  ctx.beginPath();
  ctx.arc(cx, cy - cell * 0.08, cell * 0.05, 0, Math.PI * 2);
  ctx.fill();
};
