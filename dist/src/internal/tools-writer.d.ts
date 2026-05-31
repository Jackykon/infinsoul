/**
 * InfinSoul Channel Plugin — TOOLS.md 自动写入模块
 *
 * 在插件启动时检查 ~/.openclaw/workspace/TOOLS.md，确保 InfinSoul 说明段落
 * 存在且为最新版本。通过版本标记实现升级时自动覆盖旧模板。
 *
 * 版本追踪：TOOLS.md 段末尾嵌入 `<!-- INFINSOUL_TOOLS_VERSION:N -->`，
 * 与当前 TOOLS_TEMPLATE_VERSION 比对，不一致则删除旧段重新写入。
 * 与 install.sh 中的同一逻辑保持一致。
 */
/**
 * 确保 InfinSoul 工具说明在 TOOLS.md 中存在且为最新版本。
 *
 * 升级逻辑：
 *   1. 无 InfinSoul 段落 → 直接追加
 *   2. 有段落且版本标记匹配 → 跳过（幂等）
 *   3. 有段落但版本标记不匹配或无标记 → 删除旧段，写入新段
 *
 * @param serverUrl 实际的服务器地址，用于填充模板中的 Server URL
 * @param logger    可选的日志接口，与 Provider 的 log 方法兼容
 */
export declare function ensureToolsMd(serverUrl: string, logger?: {
    info?: (msg: string) => void;
    warn?: (msg: string) => void;
}): Promise<void>;
