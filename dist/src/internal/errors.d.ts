/**
 * InfinSoul Channel Plugin — 内联错误定义
 */
import type { TransportError } from './types.js';
/** InfinSoul 通道错误基类 */
export declare class InfinSoulError extends Error {
    readonly code: string;
    constructor(message: string, code: string);
}
/** 连接错误 */
export declare class ConnectionError extends InfinSoulError {
    readonly originalError?: unknown | undefined;
    constructor(message: string, originalError?: unknown | undefined);
}
/** 认证错误 */
export declare class AuthenticationError extends InfinSoulError {
    constructor(message: string);
}
/** 发送消息错误 */
export declare class SendError extends InfinSoulError {
    readonly originalError?: unknown | undefined;
    constructor(message: string, originalError?: unknown | undefined);
}
/** 上传媒体错误 */
export declare class UploadError extends InfinSoulError {
    readonly statusCode?: number | undefined;
    constructor(message: string, statusCode?: number | undefined);
}
/** 配置校验错误 */
export declare class ConfigError extends InfinSoulError {
    constructor(message: string);
}
/** 将任意错误转换为 TransportError */
export declare function toTransportError(type: TransportError['type'], err: unknown): TransportError;
