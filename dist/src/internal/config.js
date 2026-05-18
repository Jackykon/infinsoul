/**
 * InfinSoul Channel Plugin — 内联配置规范
 */
/** 默认配置值 */
export const DEFAULT_CONFIG = {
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
/**
 * 合并用户配置与默认值，返回完整配置
 * @param userConfig 用户提供的配置（至少包含 serverUrl, agentId, apiKey）
 * @returns 合并后的完整配置
 */
export function resolveConfig(userConfig) {
    if (!userConfig.serverUrl)
        throw new Error('serverUrl is required');
    if (!userConfig.agentId)
        throw new Error('agentId is required');
    if (!userConfig.apiKey)
        throw new Error('apiKey is required');
    if (!userConfig.apiKey.startsWith('clk_') || userConfig.apiKey.length !== 52) {
        throw new Error('apiKey must be in format: clk_ + 48 hex characters');
    }
    return { ...DEFAULT_CONFIG, ...userConfig };
}
//# sourceMappingURL=config.js.map