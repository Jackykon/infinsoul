/**
 * InfinSoul Channel Plugin — 内联配置规范
 */

/** 日志级别 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** InfinSoul Channel Provider 完整配置 */
export interface InfinSoulConfig {
  // === 核心（必填）===
  /** 服务端地址，含端口，如 https://192.168.1.118:5001 */
  serverUrl: string;
  /** Agent ID (UUID) */
  agentId: string;
  /** API Key，格式 clk_ + 48位hex */
  apiKey: string;

  // === 网络（可选）===
  /** 是否验证 TLS 证书，默认 true，开发环境可设 false */
  rejectUnauthorized: boolean;
  /** HTTP 回退地址（可选，默认从 serverUrl 推导） */
  httpFallbackUrl?: string;
  /** 连接超时（毫秒） */
  connectTimeoutMs: number;

  // === 重连（可选）===
  /** 重连延迟序列（毫秒） */
  reconnectDelays: number[];
  /** 最大重连尝试次数 */
  maxReconnectAttempts: number;
  /** 重连后补捡消息条数上限 */
  catchUpLimit: number;

  // === 消息（可选）===
  /** 收到消息后自动标记已送达 */
  autoMarkDelivered: boolean;
  /** 处理消息后自动标记已读 */
  autoMarkRead: boolean;
  /** 输入状态自动取消超时（毫秒） */
  typingTimeoutMs: number;
  /** 去重缓存大小（消息 ID 数量） */
  dedupCacheSize: number;
  /** 消息最大年龄（秒），超过此时间的消息将被忽略，默认 300（5 分钟） */
  maxMessageAgeSeconds: number;
  /** 去重持久化文件路径，未设置时自动生成 */
  dedupPersistPath?: string;

  // === 降级（可选）===
  /** REST 轮询间隔（毫秒） */
  restPollIntervalMs: number;
  /** REST 心跳间隔（毫秒） */
  heartbeatIntervalMs: number;

  // === 日志（可选）===
  /** 日志级别 */
  logLevel: LogLevel;
}

/** 默认配置值 */
export const DEFAULT_CONFIG: Omit<InfinSoulConfig, 'serverUrl' | 'agentId' | 'apiKey'> = {
  rejectUnauthorized: true,
  connectTimeoutMs: 15000,
  reconnectDelays: [1000, 2000, 3000, 5000, 10000, 15000, 30000, 60000],
  maxReconnectAttempts: 8,
  catchUpLimit: 100,
  autoMarkDelivered: true,
  autoMarkRead: true,
  typingTimeoutMs: 30000,
  dedupCacheSize: 5000,
  maxMessageAgeSeconds: 300,
  restPollIntervalMs: 3000,
  heartbeatIntervalMs: 30000,
  logLevel: 'info',
};

/** 必填配置字段 */
export interface InfinSoulRequiredConfig {
  serverUrl: string;
  agentId: string;
  apiKey: string;
}

/**
 * 合并用户配置与默认值，返回完整配置
 * @param userConfig 用户提供的配置（至少包含 serverUrl, agentId, apiKey）
 * @returns 合并后的完整配置
 */
export function resolveConfig(
  userConfig: InfinSoulRequiredConfig & Partial<InfinSoulConfig>
): InfinSoulConfig {
  if (!userConfig.serverUrl) throw new Error('serverUrl is required');
  if (!userConfig.agentId) throw new Error('agentId is required');
  if (!userConfig.apiKey) throw new Error('apiKey is required');

  if (!userConfig.apiKey.startsWith('clk_') || userConfig.apiKey.length !== 52) {
    throw new Error('apiKey must be in format: clk_ + 48 hex characters');
  }

  return { ...DEFAULT_CONFIG, ...userConfig };
}
