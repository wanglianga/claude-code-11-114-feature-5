import type { HintRecord, LevelData, SessionRecord } from '../game/types';

/**
 * 本地持久化统一接口，浏览器实现走 IndexedDB，测试用内存实现。
 * 三个对象仓：
 * - levels：关卡（keyPath id）
 * - sessions：试玩进度（keyPath levelId）
 * - hints：提示历史（keyPath id，按 levelId 建索引）
 * 全程本地，不访问任何远程服务。
 */
export interface WorkbenchStore {
  putLevel(level: LevelData): Promise<void>;
  getLevel(id: string): Promise<LevelData | undefined>;
  listLevels(): Promise<LevelData[]>;
  deleteLevel(id: string): Promise<void>;

  putSession(session: SessionRecord): Promise<void>;
  getSession(levelId: string): Promise<SessionRecord | undefined>;
  deleteSession(levelId: string): Promise<void>;

  addHint(hint: HintRecord): Promise<void>;
  listHints(levelId: string): Promise<HintRecord[]>;
  clearHints(levelId: string): Promise<void>;
}

const DB_NAME = 'sokoban-workbench';
const DB_VERSION = 1;
const LEVEL_STORE = 'levels';
const SESSION_STORE = 'sessions';
const HINT_STORE = 'hints';

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LEVEL_STORE)) {
        db.createObjectStore(LEVEL_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(SESSION_STORE)) {
        db.createObjectStore(SESSION_STORE, { keyPath: 'levelId' });
      }
      if (!db.objectStoreNames.contains(HINT_STORE)) {
        const store = db.createObjectStore(HINT_STORE, { keyPath: 'id' });
        store.createIndex('byLevel', 'levelId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const tx = <T>(
  db: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> =>
  new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = fn(transaction.objectStore(storeName));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

export class IndexedDbStore implements WorkbenchStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private db(): Promise<IDBDatabase> {
    if (!this.dbPromise) this.dbPromise = openDb();
    return this.dbPromise;
  }

  async putLevel(level: LevelData): Promise<void> {
    const db = await this.db();
    await tx(db, LEVEL_STORE, 'readwrite', (s) => s.put(level));
  }

  async getLevel(id: string): Promise<LevelData | undefined> {
    const db = await this.db();
    return tx(db, LEVEL_STORE, 'readonly', (s) => s.get(id));
  }

  async listLevels(): Promise<LevelData[]> {
    const db = await this.db();
    const all = await tx<LevelData[]>(db, LEVEL_STORE, 'readonly', (s) => s.getAll());
    return [...all].sort((a, b) => a.updatedAt - b.updatedAt);
  }

  async deleteLevel(id: string): Promise<void> {
    const db = await this.db();
    await tx(db, LEVEL_STORE, 'readwrite', (s) => s.delete(id));
    await tx(db, SESSION_STORE, 'readwrite', (s) => s.delete(id));
    // 提示按索引删除。
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(HINT_STORE, 'readwrite');
      const store = transaction.objectStore(HINT_STORE);
      const req = store.index('byLevel').getAllKeys(id);
      req.onsuccess = () => {
        const keys = req.result as IDBValidKey[];
        keys.forEach((k) => store.delete(k));
        transaction.oncomplete = () => resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async putSession(session: SessionRecord): Promise<void> {
    const db = await this.db();
    await tx(db, SESSION_STORE, 'readwrite', (s) => s.put(session));
  }

  async getSession(levelId: string): Promise<SessionRecord | undefined> {
    const db = await this.db();
    return tx(db, SESSION_STORE, 'readonly', (s) => s.get(levelId));
  }

  async deleteSession(levelId: string): Promise<void> {
    const db = await this.db();
    await tx(db, SESSION_STORE, 'readwrite', (s) => s.delete(levelId));
  }

  async addHint(hint: HintRecord): Promise<void> {
    const db = await this.db();
    await tx(db, HINT_STORE, 'readwrite', (s) => s.add(hint));
  }

  async listHints(levelId: string): Promise<HintRecord[]> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(HINT_STORE, 'readonly');
      const req = transaction
        .objectStore(HINT_STORE)
        .index('byLevel')
        .getAll(levelId);
      req.onsuccess = () =>
        resolve([...(req.result as HintRecord[])].sort((a, b) => a.createdAt - b.createdAt));
      req.onerror = () => reject(req.error);
    });
  }

  async clearHints(levelId: string): Promise<void> {
    const db = await this.db();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(HINT_STORE, 'readwrite');
      const store = transaction.objectStore(HINT_STORE);
      const req = store.index('byLevel').getAllKeys(levelId);
      req.onsuccess = () => {
        const keys = req.result as IDBValidKey[];
        keys.forEach((k) => store.delete(k));
        transaction.oncomplete = () => resolve();
      };
      req.onerror = () => reject(req.error);
    });
  }
}

/** 同接口的内存实现，供单元测试与无 IndexedDB 环境使用。 */
export class MemoryStore implements WorkbenchStore {
  levels = new Map<string, LevelData>();
  sessions = new Map<string, SessionRecord>();
  hints = new Map<string, HintRecord>();

  async putLevel(level: LevelData): Promise<void> {
    this.levels.set(level.id, structuredClone(level));
  }
  async getLevel(id: string): Promise<LevelData | undefined> {
    const v = this.levels.get(id);
    return v ? structuredClone(v) : undefined;
  }
  async listLevels(): Promise<LevelData[]> {
    return [...this.levels.values()]
      .map((v) => structuredClone(v))
      .sort((a, b) => a.updatedAt - b.updatedAt);
  }
  async deleteLevel(id: string): Promise<void> {
    this.levels.delete(id);
    this.sessions.delete(id);
    this.hints.forEach((h, key) => {
      if (h.levelId === id) this.hints.delete(key);
    });
  }
  async putSession(session: SessionRecord): Promise<void> {
    this.sessions.set(session.levelId, structuredClone(session));
  }
  async getSession(levelId: string): Promise<SessionRecord | undefined> {
    const v = this.sessions.get(levelId);
    return v ? structuredClone(v) : undefined;
  }
  async deleteSession(levelId: string): Promise<void> {
    this.sessions.delete(levelId);
  }
  async addHint(hint: HintRecord): Promise<void> {
    this.hints.set(hint.id, structuredClone(hint));
  }
  async listHints(levelId: string): Promise<HintRecord[]> {
    return [...this.hints.values()]
      .filter((h) => h.levelId === levelId)
      .map((h) => structuredClone(h))
      .sort((a, b) => a.createdAt - b.createdAt);
  }
  async clearHints(levelId: string): Promise<void> {
    this.hints.forEach((h, key) => {
      if (h.levelId === levelId) this.hints.delete(key);
    });
  }
}
