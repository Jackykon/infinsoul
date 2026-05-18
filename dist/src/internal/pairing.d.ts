/**
 * InfinSoul Channel Plugin — 配对码流程
 *
 * 当插件配置中缺少 agentId/apiKey 但已配置 serverUrl 时，
 * 自动进入配对模式：请求配对码 → 终端显示 → 轮询等待绑定 → 获取凭据。
 */
/** 配对结果 */
export interface PairingResult {
    agentId: string;
    apiKey: string;
    agentName: string;
}
/** 配对失败错误 */
export declare class PairingError extends Error {
    constructor(message: string);
}
/**
 * 带重试的配对流程
 *
 * 如果配对码过期未绑定，自动重新请求新的配对码，最多重试 maxRetries 次。
 *
 * @param serverUrl InfinSoul 服务器地址
 * @param rejectUnauthorized 是否验证 TLS 证书
 * @param maxRetries 最大重试次数（默认3次）
 * @throws PairingError 超过最大重试次数时抛出
 */
export declare function pairingWithRetry(serverUrl: string, rejectUnauthorized: boolean, // TLS verification handled natively by Node.js — Let's Encrypt cert is valid
maxRetries?: number, agentName?: string, avatarUrl?: string): Promise<PairingResult>;
