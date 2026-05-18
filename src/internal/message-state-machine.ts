/**
 * InfinSoul Channel Plugin — 内联消息状态机（去重 + 持久化）
 */

import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

/** 消息处理状态 */
type MessageState = 'seen' | 'tracked';

/** 持久化文件中存储的数据结构 */
interface PersistedState {
  cache: [string, MessageState][];
  lastProcessedMessageId: string | null;
  lastProcessedTimestamp: string | null;
}

/**
 * 消息状态机实现
 *
 * 使用 JavaScript Map 的插入顺序特性实现 FIFO 淘汰策略。
 * 当缓存达到 maxSize 时，自动淘汰最早加入的条目。
 * 支持可选的文件持久化，重启后可恢复去重状态。
 */
export class MessageStateMachine {
  private readonly _cache: Map<string, MessageState>;
  private readonly _maxSize: number;
  private _persistPath: string | null;
  private lastProcessedMessageId: string | null;
  private lastProcessedTimestamp: string | null;
  private _saveTimer: NodeJS.Timeout | null = null;

  constructor(maxSize: number = 5000, persistPath?: string) {
    if (!Number.isInteger(maxSize) || maxSize <= 0) {
      throw new TypeError('maxSize must be a positive integer');
    }
    this._maxSize = maxSize;
    this._cache = new Map<string, MessageState>();
    this._persistPath = persistPath ?? null;
    this.lastProcessedMessageId = null;
    this.lastProcessedTimestamp = null;
  }

  /** 检查消息是否已被处理过 */
  hasSeen(messageId: string): boolean {
    return this._cache.has(messageId);
  }

  /**
   * 标记消息为已见（仅标记，不做其他处理）
   * 用于跳过已撤回、已过期或不需要深度处理的场景。
   */
  markSeen(messageId: string): void {
    if (this._cache.has(messageId)) return;
    this._ensureCapacity();
    this._cache.set(messageId, 'seen');
  }

  /**
   * 追踪消息（标记为已见 + 记录为已处理）
   * @param messageId 消息 ID
   * @param timestamp 可选，消息时间戳（ISO 日期字符串）
   */
  track(messageId: string, timestamp?: string): void {
    if (this._cache.get(messageId) === 'tracked') return;
    if (!this._cache.has(messageId)) {
      this._ensureCapacity();
    }
    this._cache.set(messageId, 'tracked');
    this.lastProcessedMessageId = messageId;
    this.lastProcessedTimestamp = timestamp ?? new Date().toISOString();
    this._scheduleSave();
  }

  get size(): number {
    return this._cache.size;
  }

  /** 获取最后处理的消息 ID */
  get getLastProcessedMessageId(): string | null {
    return this.lastProcessedMessageId;
  }

  /** 获取最后处理的消息时间戳 */
  get getLastProcessedTimestamp(): string | null {
    return this.lastProcessedTimestamp;
  }

  /**
   * 清除内存缓存，但不删除持久化文件，也不重置 lastProcessed 字段。
   * 适用于断开连接时释放内存，但保留重启后的恢复能力。
   */
  clear(): void {
    this._cache.clear();
  }

  /**
   * 从持久化文件加载状态
   * 恢复 _cache、lastProcessedMessageId、lastProcessedTimestamp
   * 如果文件不存在则静默跳过（全新启动）
   */
  async load(): Promise<void> {
    if (!this._persistPath) return;
    try {
      const data = await readFile(this._persistPath, 'utf-8');
      const state: PersistedState = JSON.parse(data);
      this._cache.clear();
      // 只恢复最近 _maxSize 条，避免超过容量
      const entries = state.cache.slice(-this._maxSize);
      for (const [key, value] of entries) {
        this._cache.set(key, value);
      }
      this.lastProcessedMessageId = state.lastProcessedMessageId ?? null;
      this.lastProcessedTimestamp = state.lastProcessedTimestamp ?? null;
    } catch {
      // 文件不存在或解析失败，静默忽略（全新启动）
    }
  }

  /**
   * 将当前状态保存到持久化文件
   * 存储：缓存条目（最近 _maxSize 条）、lastProcessedMessageId、lastProcessedTimestamp
   */
  async save(): Promise<void> {
    if (!this._persistPath) return;
    try {
      const state: PersistedState = {
        cache: Array.from(this._cache.entries()).slice(-this._maxSize),
        lastProcessedMessageId: this.lastProcessedMessageId,
        lastProcessedTimestamp: this.lastProcessedTimestamp,
      };
      await mkdir(dirname(this._persistPath), { recursive: true });
      await writeFile(this._persistPath, JSON.stringify(state), 'utf-8');
    } catch {
      // 持久化写入失败不应影响核心功能
    }
  }

  private _ensureCapacity(): void {
    if (this._cache.size >= this._maxSize) {
      const oldestKey = this._cache.keys().next().value as string | undefined;
      if (oldestKey !== undefined) {
        this._cache.delete(oldestKey);
      }
    }
  }

  /**
   * 防抖保存：最多每秒保存一次，避免频繁 I/O
   */
  private _scheduleSave(): void {
    if (!this._persistPath) return;
    if (this._saveTimer) return;
    this._saveTimer = setTimeout(async () => {
      this._saveTimer = null;
      await this.save();
    }, 1000);
  }
}
