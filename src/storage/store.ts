import { IndexedDbStore, MemoryStore, type WorkbenchStore } from './db';

/** 浏览器优先使用 IndexedDB；环境不支持时降级到内存存储（数据不持久但功能可用）。 */
export const getStore = (): WorkbenchStore => {
  if (typeof indexedDB !== 'undefined') {
    return new IndexedDbStore();
  }
  return new MemoryStore();
};
