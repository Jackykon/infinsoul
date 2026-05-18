/**
 * InfinSoul Channel Plugin — 内联错误定义
 */
/** InfinSoul 通道错误基类 */
export class InfinSoulError extends Error {
    code;
    constructor(message, code) {
        super(message);
        this.code = code;
        this.name = 'InfinSoulError';
    }
}
/** 连接错误 */
export class ConnectionError extends InfinSoulError {
    originalError;
    constructor(message, originalError) {
        super(message, 'CONNECTION_ERROR');
        this.originalError = originalError;
        this.name = 'ConnectionError';
    }
}
/** 认证错误 */
export class AuthenticationError extends InfinSoulError {
    constructor(message) {
        super(message, 'AUTH_ERROR');
        this.name = 'AuthenticationError';
    }
}
/** 发送消息错误 */
export class SendError extends InfinSoulError {
    originalError;
    constructor(message, originalError) {
        super(message, 'SEND_ERROR');
        this.originalError = originalError;
        this.name = 'SendError';
    }
}
/** 上传媒体错误 */
export class UploadError extends InfinSoulError {
    statusCode;
    constructor(message, statusCode) {
        super(message, 'UPLOAD_ERROR');
        this.statusCode = statusCode;
        this.name = 'UploadError';
    }
}
/** 配置校验错误 */
export class ConfigError extends InfinSoulError {
    constructor(message) {
        super(message, 'CONFIG_ERROR');
        this.name = 'ConfigError';
    }
}
/** 将任意错误转换为 TransportError */
export function toTransportError(type, err) {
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
//# sourceMappingURL=errors.js.map