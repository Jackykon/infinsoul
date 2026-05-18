/**
 * InfinSoul Channel Plugin — 内联错误定义
 */

import type { TransportError } from './types.js';

/** InfinSoul 通道错误基类 */
export class InfinSoulError extends Error {
  constructor(message: string, public readonly code: string) {
    super(message);
    this.name = 'InfinSoulError';
  }
}

/** 连接错误 */
export class ConnectionError extends InfinSoulError {
  constructor(message: string, public readonly originalError?: unknown) {
    super(message, 'CONNECTION_ERROR');
    this.name = 'ConnectionError';
  }
}

/** 认证错误 */
export class AuthenticationError extends InfinSoulError {
  constructor(message: string) {
    super(message, 'AUTH_ERROR');
    this.name = 'AuthenticationError';
  }
}

/** 发送消息错误 */
export class SendError extends InfinSoulError {
  constructor(message: string, public readonly originalError?: unknown) {
    super(message, 'SEND_ERROR');
    this.name = 'SendError';
  }
}

/** 上传媒体错误 */
export class UploadError extends InfinSoulError {
  constructor(message: string, public readonly statusCode?: number) {
    super(message, 'UPLOAD_ERROR');
    this.name = 'UploadError';
  }
}

/** 配置校验错误 */
export class ConfigError extends InfinSoulError {
  constructor(message: string) {
    super(message, 'CONFIG_ERROR');
    this.name = 'ConfigError';
  }
}

/** 将任意错误转换为 TransportError */
export function toTransportError(
  type: TransportError['type'],
  err: unknown
): TransportError {
  if (err instanceof InfinSoulError) {
    return {
      type,
      message: err.message,
      originalError: err,
    };
  }
  if (err instanceof Error) {
    return {
      type,
      message: err.message,
      originalError: err,
    };
  }
  return {
    type,
    message: String(err),
    originalError: err,
  };
}
