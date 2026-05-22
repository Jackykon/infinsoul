/**
 * InfinSoul Channel Plugin — TOOLS.md 自动写入模块
 *
 * 在插件首次连接成功时，将 InfinSoul 媒体发送说明追加到
 * ~/.openclaw/workspace/TOOLS.md，使 AI Agent 即使未通过 install.sh
 * 安装也能获知文件发送机制的使用方法。
 *
 * 幂等保证：以 `## InfinSoul Channel Plugin` 为标识，
 * 若 TOOLS.md 中已包含该标题则跳过写入。
 * 与 install.sh 中的同一逻辑保持一致。
 */
/**
 * 将 InfinSoul 媒体发送说明写入 TOOLS.md（若尚未写入）。
 *
 * @param serverUrl 实际的服务器地址，用于填充模板中的 Server URL
 * @param logger    可选的日志接口，与 Provider 的 log 方法兼容
 */
export declare function ensureToolsMd(serverUrl: string, logger?: {
    info?: (msg: string) => void;
    warn?: (msg: string) => void;
}): Promise<void>;
