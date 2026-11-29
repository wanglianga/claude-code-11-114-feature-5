/**
 * 确定性随机数：候选生成必须可由“种子 + 算法版本”完整复现，
 * 因此这里不使用 Math.random / Date.now，所有随机性都来自显式种子。
 */

/** 候选生成算法版本：生成逻辑或默认参数变化时递增，随候选 provenance 一并保存。 */
export const ALGORITHM_VERSION = '1.0.0';

/** 字符串种子经 xmur3 折叠为 32 位无符号整数；数字种子直接取整。 */
export const hashSeed = (seed: string | number): number => {
  if (typeof seed === 'number') return seed >>> 0;
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i += 1) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
};

/**
 * mulberry32 PRNG：周期 2^32，纯整数种子，同种子严格同序列。
 * 每次 next() 返回 [0,1) 的浮点；所有上层采样都经由本对象，保证可复跑。
 */
export class Rng {
  private state: number;

  constructor(seed: string | number) {
    this.state = hashSeed(seed);
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** [min, max] 闭区间整数。 */
  int(min: number, max: number): number {
    if (max < min) throw new Error(`随机区间非法：[${min}, ${max}]`);
    return min + Math.floor(this.next() * (max - min + 1));
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) throw new Error('不能从空数组中取样');
    return items[this.int(0, items.length - 1)];
  }

  /** 以概率 p 返回 true（p 取 [0,1]）。 */
  chance(p: number): boolean {
    return this.next() < p;
  }

  /** Fisher–Yates 原地洗牌的副本，不修改入参。 */
  shuffle<T>(items: readonly T[]): T[] {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = this.int(0, i);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  /** 从数组中无放回取 n 个；n 超过长度时返回全量洗牌结果。 */
  sample<T>(items: readonly T[], n: number): T[] {
    return this.shuffle(items).slice(0, Math.max(0, Math.min(n, items.length)));
  }
}

export const createRng = (seed: string | number): Rng => new Rng(seed);
