import type { Dir, Pos } from './dirs';

/**
 * 棋盘分层模型：
 * - base：底层，每格是墙 wall 或可走格 floor；目标点挂在可走格之上（可与玩家/箱叠加）。
 * - 占用层：玩家一个，箱子若干；实体只允许落在可走格。
 */
export type CellType = 'wall' | 'floor';

/** 候选生成策略：倒推拉箱（创作态）或随机抽样后正向验证。 */
export type GenerateStrategy = 'reverse' | 'random';

/** 候选在一次生成批次中的处置结论。 */
export type CandidateVerdict =
  | 'accepted' // 已证明合法、未完成、有解且最少推动达到门槛
  | 'rejected' // 被某条规则拦截（拒因见 rejectReason）
  | 'pending'; // 预算耗尽仍未完成验证，证据不足，不算无解也不入选

/**
 * 候选出身与可复现证据。随正式关卡一起保存：
 * 同种子 + 同算法版本 + 同参数复跑，应能解释同一候选的产生过程。
 */
export interface LevelProvenance {
  strategy: GenerateStrategy;
  /** 作者给定的原始种子（字符串形式，数字种子也转字符串保存）。 */
  seed: string;
  /** 生成器算法版本，见 rng.ALGORITHM_VERSION。 */
  algorithmVersion: string;
  /** 作者设定的最少推动门槛。 */
  minPushThreshold: number;
  /** 作者设定的求解器状态预算。 */
  budget: number;
  /** 倒推构造或抽样所用的推动/尝试序号，便于定位候选。 */
  attemptIndex: number;
  /**
   * 倒推策略记录的拉箱步数（构造长度）。它只是构造过程，不能代替难度证明；
   * 随机抽样策略为 0。
   */
  constructedPushes: number;
}

export interface LevelData {
  id: string;
  name: string;
  width: number;
  height: number;
  /** 长度 width*height，按行优先索引。 */
  base: CellType[];
  /** 目标格坐标，可与玩家或箱子重叠，箱移走后目标仍在。 */
  goals: Pos[];
  player: Pos;
  boxes: Pos[];
  /** 由候选生成器产出的关卡携带出身证据；手工/样例关卡无此字段。 */
  provenance?: LevelProvenance;
  createdAt: number;
  updatedAt: number;
}

/** 编辑器内部使用的逐格放置内容（互斥工具，提交时拆成分层数据）。 */
export type EditorTool = 'wall' | 'floor' | 'goal' | 'box' | 'player' | 'erase';

export interface EditorCell {
  wall: boolean;
  goal: boolean;
  box: boolean;
  player: boolean;
}

export interface EditorBoard {
  width: number;
  height: number;
  cells: EditorCell[];
}

/** 一次移动的结果记录，用于撤销与回放。 */
export interface MoveRecord {
  dir: Dir;
  /** 是否发生了推箱。 */
  pushed: boolean;
  /** 推箱时被推动的箱子序号（boxes 数组下标）。 */
  boxIndex?: number;
  from: Pos;
  to: Pos;
  /** 推箱时箱子的起点与落点。 */
  boxFrom?: Pos;
  boxTo?: Pos;
  /** 移动后是否处于通关态。 */
  wonAfter: boolean;
}

export interface GameState {
  player: Pos;
  boxes: Pos[];
  /** 历史记录，栈顶为最近一步；重开清空，撤销弹出。 */
  history: MoveRecord[];
  won: boolean;
}

/** 求解器产出的单步计划：先走一段空走，再沿 dir 推一次箱。 */
export interface PushStep {
  dir: Dir;
  boxIndex: number;
  /** 推动前玩家空走经过的格子（含起点之外的每一步落点，不含推箱落点）。 */
  walk: Pos[];
  playerFrom: Pos;
  playerTo: Pos;
  boxFrom: Pos;
  boxTo: Pos;
}

export type SolveStatus = 'solved' | 'budget' | 'unsolvable';

export interface SolveResult {
  status: SolveStatus;
  /** solved 时为完整推动计划，其余为空。 */
  steps: PushStep[];
  /** 最少推动次数；budget/unsolvable 时为 null。 */
  minPushes: number | null;
  /** budget 时给出已探到的最优候选（可能为空数组表示还没找到任何解）。 */
  candidate: PushStep[];
  candidatePushes: number | null;
  /** 统计信息，便于核对预算与证明完整性。 */
  exploredStates: number;
  budget: number;
  /** 固定求解时的棋盘快照指纹；棋盘改动后该结果立即失效。 */
  fingerprint: string;
}

/** 存入 IndexedDB 的关卡会话（试玩进度）。 */
export interface SessionRecord {
  levelId: string;
  player: Pos;
  boxes: Pos[];
  history: MoveRecord[];
  won: boolean;
  /** 棋盘纪元，随重开递增并持久化，保证重开前的提示跨会话仍不可执行。 */
  epoch: number;
  updatedAt: number;
}

/** 提示历史：只保留结果，棋盘改动后不可直接执行。 */
export interface HintRecord {
  id: string;
  levelId: string;
  createdAt: number;
  fingerprint: string;
  /**
   * 棋盘纪元：每次重开 +1。即使重开后局面坐标恰好与快照相同，
   * 纪元不同也判定为“仅历史、不可直接执行”，符合快照固定语义。
   */
  epoch: number;
  status: SolveStatus;
  minPushes: number | null;
  candidatePushes: number | null;
  exploredStates: number;
  budget: number;
  steps: PushStep[];
}
