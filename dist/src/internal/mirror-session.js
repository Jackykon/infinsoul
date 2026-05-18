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
import { appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
// ==================== 核心函数 ====================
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
export async function mirrorToMainSession(options) {
    try {
        const { role, messageId, text, mediaUrl, mediaMime, timestamp, channelRuntime, logger, prefix } = options;
        // ---------- 步骤 1：获取 sessions.json 路径 ----------
        // 优先通过 channelRuntime SDK API 获取 storePath（即 sessions.json 的完整路径）
        let sessionsJsonPath;
        if (typeof channelRuntime?.session?.resolveStorePath === 'function') {
            sessionsJsonPath = channelRuntime.session.resolveStorePath(undefined, { agentId: 'main' });
        }
        // fallback：如果 channelRuntime API 不可用，尝试从环境变量推断
        if (!sessionsJsonPath) {
            const stateDir = process.env.OPENCLAW_STATE_DIR;
            if (stateDir) {
                sessionsJsonPath = join(stateDir, 'agents', 'main', 'sessions', 'sessions.json');
            }
        }
        if (!sessionsJsonPath) {
            logger?.warn?.(`[InfinSoul:Mirror] Cannot resolve sessions.json path — skipping mirror for msgId=${messageId}`);
            return;
        }
        logger?.info?.(`[InfinSoul:Mirror] sessions.json path: ${sessionsJsonPath}`);
        // ---------- 步骤 2：读取 sessions.json，查找 main session ----------
        if (!existsSync(sessionsJsonPath)) {
            logger?.warn?.(`[InfinSoul:Mirror] sessions.json not found at ${sessionsJsonPath} — skipping mirror`);
            return;
        }
        const sessionsDir = dirname(sessionsJsonPath);
        const rawStore = readFileSync(sessionsJsonPath, 'utf-8');
        let store;
        try {
            store = JSON.parse(rawStore);
        }
        catch {
            logger?.warn?.(`[InfinSoul:Mirror] Failed to parse sessions.json — skipping mirror`);
            return;
        }
        // 优先使用传入的 sessionKey 查找
        let targetEntry = options.sessionKey ? store[options.sessionKey] : undefined;
        // 其次尝试 per-channel-peer 格式
        if (!targetEntry && options.peerId) {
            const channelKey = `agent:main:infinsoul:direct:${options.peerId}`;
            targetEntry = store[channelKey];
        }
        // 最后 fallback 到 agent:main:main
        if (!targetEntry) {
            targetEntry = store['agent:main:main'];
        }
        if (!targetEntry?.sessionId) {
            logger?.warn?.(`[InfinSoul:Mirror] No matching session entry in sessions.json — skipping mirror`);
            return;
        }
        const sessionId = targetEntry.sessionId;
        // ---------- 步骤 3：拼接 JSONL 文件路径 ----------
        // JSONL 文件与 sessions.json 同目录：{sessionsDir}/{sessionId}.jsonl
        const jsonlPath = join(sessionsDir, `${sessionId}.jsonl`);
        // 确保目录存在（防止首次运行时 sessions 目录缺失）
        if (!existsSync(sessionsDir)) {
            mkdirSync(sessionsDir, { recursive: true });
        }
        // ---------- 步骤 4：构造 JSONL 条目 ----------
        const isoTimestamp = new Date(timestamp).toISOString();
        const msTimestamp = typeof timestamp === 'number'
            ? timestamp
            : new Date(timestamp).getTime();
        // 构造 content 数组
        const content = [];
        // user 角色文本加前缀标识来源
        const displayText = role === 'user' && text
            ? `${prefix ?? '[来自 InfinSoul App]'} ${text}`
            : text;
        if (displayText) {
            content.push({ type: 'text', text: displayText });
        }
        // 如有媒体 URL，追加 file_url 条目（含 MIME 提示）
        if (mediaUrl) {
            content.push({ type: 'file_url', url: mediaUrl });
        }
        // mediaMime 当前暂未使用，保留接口供后续 JSONL 条目扩展
        // 跳过空消息（无文本也无媒体）
        if (content.length === 0) {
            logger?.warn?.(`[InfinSoul:Mirror] Empty message content — skipping mirror for msgId=${messageId}`);
            return;
        }
        // ---------- 步骤 4.5：从 JSONL 末尾节点解析 parentId（维持消息链路） ----------
        // OpenClaw transcript 以 parentId 串成链，Web UI 从最新叶子回溯渲染历史。
        // 强制 parentId=null 会让镜像条目成为新的根 → 之前的历史脱链 → 用户感知“清空”。
        // 因此追加前必须将 parentId 指向 JSONL 文件中最后一条有效消息的 id。
        let resolvedParentId = null;
        if (existsSync(jsonlPath)) {
            try {
                const raw = readFileSync(jsonlPath, 'utf-8');
                const lines = raw.split('\n');
                for (let i = lines.length - 1; i >= 0; i--) {
                    const trimmed = lines[i].trim();
                    if (!trimmed)
                        continue;
                    try {
                        const parsed = JSON.parse(trimmed);
                        if (parsed && typeof parsed.id === 'string') {
                            resolvedParentId = parsed.id;
                            break;
                        }
                    }
                    catch {
                        // 跳过格式错误的行，继续向前查找
                    }
                }
            }
            catch (tailErr) {
                logger?.warn?.(`[InfinSoul:Mirror] Failed to read JSONL tail for parentId on ${jsonlPath}: ${tailErr instanceof Error ? tailErr.message : String(tailErr)}`);
            }
        }
        const entry = {
            type: 'message',
            id: `infinsoul-mirror-${messageId}`,
            parentId: resolvedParentId,
            timestamp: isoTimestamp,
            message: {
                role,
                content,
                timestamp: msTimestamp,
            },
            metadata: {
                source: 'infinsoul',
                messageId,
                isMirror: true,
            },
        };
        // ---------- 步骤 5：原子追加写入 JSONL ----------
        const line = JSON.stringify(entry) + '\n';
        appendFileSync(jsonlPath, line, 'utf-8');
        logger?.info?.(`[InfinSoul:Mirror] Mirrored ${role} message to ${jsonlPath} (msgId=${messageId})`);
    }
    catch (err) {
        // 整个函数体安全兜底：任何异常仅 warn，绝不 throw
        const errMsg = err instanceof Error ? err.message : String(err);
        options.logger?.warn?.(`[InfinSoul:Mirror] Mirror failed for msgId=${options.messageId}: ${errMsg}`);
    }
}
//# sourceMappingURL=mirror-session.js.map