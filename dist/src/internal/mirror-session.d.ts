/**
 * InfinSoul Channel Plugin — 跨渠道会话镜像
 *
 * 将 InfinSoul App 的用户消息单向镜像写入 OpenClaw main session 的 JSONL 文件，
 * 实现 App → Web UI 的上下文同步。仅镜像用户消息，不触发第二次 Agent dispatch。
 *
 * 设计原则：
 * - 非侵入式：仅在 deliver 回调后追加逻辑，不修改消息流
 * - 静默失败：任何错误仅 warn 日志，绝不 throw 或阻塞调用方
 * - 原子写入：使用 appendFileSync 一行 JSON + '\n'，避免并发写入竞争
 * - 优先使用 channelRuntime SDK API 获取路径，而非硬编码
 */
/** 镜像写入选项 */
export interface MirrorOptions {
    /** 消息角色：user（来自 App 用户）或 assistant（Agent 回复） */
    role: 'user' | 'assistant';
    /** 原始消息 ID */
    messageId: string;
    /** 消息文本 */
    text: string;
    /** 外部媒体文件 URL（可选） */
    mediaUrl?: string;
    /** 媒体 MIME 类型（可选） */
    mediaMime?: string;
    /** 时间戳：ISO-8601 字符串或毫秒时间戳 */
    timestamp: number | string;
    /** 用户消息前缀（默认 '[来自 InfinSoul App]'） */
    prefix?: string;
    /** OpenClaw channel runtime 对象，用于获取数据目录路径 */
    channelRuntime: any;
    /** 消息实际所属的 session key（用于 per-channel-peer 模式下定位目标 session） */
    sessionKey?: string;
    /** 对等体 ID（用于 per-channel-peer 格式备选查询） */
    peerId?: string;
    /** 可选日志器 */
    logger?: {
        info?: (m: string) => void;
        warn?: (m: string) => void;
        error?: (m: string) => void;
    };
}
/**
 * 将消息镜像写入 OpenClaw main session 的 JSONL 文件
 *
 * 通过 channelRuntime.session.resolveStorePath 获取 sessions.json 路径，
 * 读取 agent:main:main 条目的 sessionId，拼接 JSONL 文件路径后原子追加。
 *
 * 整个函数体包裹 try-catch，任何失败仅 logger.warn 记录，绝不 throw。
 *
 * @param options 镜像写入选项
 */
export declare function mirrorToMainSession(options: MirrorOptions): Promise<void>;
