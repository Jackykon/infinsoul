/**
 * InfinSoul Channel Plugin — 内联消息状态机（去重 + 持久化）
 */
/**
 * 消息状态机实现
 *
 * 使用 JavaScript Map 的插入顺序特性实现 FIFO 淘汰策略。
 * 当缓存达到 maxSize 时，自动淘汰最早加入的条目。
 * 支持可选的文件持久化，重启后可恢复去重状态。
 */
export declare class MessageStateMachine {
    private readonly _cache;
    private readonly _maxSize;
    private _persistPath;
    private lastProcessedMessageId;
    private lastProcessedTimestamp;
    private _saveTimer;
    constructor(maxSize?: number, persistPath?: string);
    /** 检查消息是否已被处理过 */
    hasSeen(messageId: string): boolean;
    /**
     * 标记消息为已见（仅标记，不做其他处理）
     * 用于跳过已撤回、已过期或不需要深度处理的场景。
     */
    markSeen(messageId: string): void;
    /**
     * 追踪消息（标记为已见 + 记录为已处理）
     * @param messageId 消息 ID
     * @param timestamp 可选，消息时间戳（ISO 日期字符串）
     */
    track(messageId: string, timestamp?: string): void;
    get size(): number;
    /** 获取最后处理的消息 ID */
    get getLastProcessedMessageId(): string | null;
    /** 获取最后处理的消息时间戳 */
    get getLastProcessedTimestamp(): string | null;
    /**
     * 清除内存缓存，但不删除持久化文件，也不重置 lastProcessed 字段。
     * 适用于断开连接时释放内存，但保留重启后的恢复能力。
     */
    clear(): void;
    /**
     * 从持久化文件加载状态
     * 恢复 _cache、lastProcessedMessageId、lastProcessedTimestamp
     * 如果文件不存在则静默跳过（全新启动）
     */
    load(): Promise<void>;
    /**
     * 将当前状态保存到持久化文件
     * 存储：缓存条目（最近 _maxSize 条）、lastProcessedMessageId、lastProcessedTimestamp
     */
    save(): Promise<void>;
    private _ensureCapacity;
    /**
     * 防抖保存：最多每秒保存一次，避免频繁 I/O
     */
    private _scheduleSave;
}
