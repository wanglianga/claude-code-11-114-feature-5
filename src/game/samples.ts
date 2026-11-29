import { boardToLevel, parseAscii } from './editor';
import type { LevelData } from './types';

/**
 * 内置样例（字符格式，提交时同样经过校验与外围补墙）：
 * - 入门：直线两推；
 * - 绕箱背：玩家被短墙隔开，必须绕行到箱子另一侧才能推箱，检验空走路线还原；
 * - 双箱：两个箱子两个目标；
 * - 封闭目标：目标在墙后，用于演示“已证明无解”；
 * - 封走廊：推动箱子可封住走廊口，检验旧可达区域失效。
 */

const SAMPLE_ASCII: Record<string, string[]> = {
  starter: ['#######', '#     #', '# @$ .#', '#     #', '#######'],
  around: [
    '#########',
    '#       #',
    '#  $ .  #',
    '#  ###  #',
    '#  @    #',
    '#       #',
    '#########',
  ],
  twin: [
    '##########',
    '#        #',
    '# $  .   #',
    '# @   .$ #',
    '#        #',
    '##########',
  ],
  sealed: ['########', '#@$  #.#', '########'],
  corridor: [
    '###########',
    '#   #     #',
    '# $ #   . #',
    '#   #     #',
    '#         #',
    '#   #     #',
    '# @ #     #',
    '###########',
  ],
};

export interface SampleMeta {
  key: string;
  name: string;
  description: string;
}

export const SAMPLE_META: SampleMeta[] = [
  { key: 'starter', name: '样例·入门', description: '直线推动两次即通关' },
  { key: 'around', name: '样例·绕箱背', description: '必须绕行到箱后才能推箱' },
  { key: 'twin', name: '样例·双箱', description: '两个箱子与两个目标' },
  { key: 'sealed', name: '样例·封闭目标', description: '目标在墙后，可证明无解' },
  { key: 'corridor', name: '样例·封走廊', description: '推箱可封死走廊，旧区域失效' },
];

export const buildSampleLevel = (key: string): LevelData => {
  const rows = SAMPLE_ASCII[key];
  if (!rows) throw new Error(`未知样例：${key}`);
  const meta = SAMPLE_META.find((m) => m.key === key)!;
  const board = parseAscii(rows);
  return boardToLevel(board, meta.name, `sample_${key}`, 0);
};
