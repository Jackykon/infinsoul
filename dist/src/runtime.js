/**
 * InfinSoul Channel Plugin — 运行时注册
 *
 * 包含：
 * - 运行时存储（setInfinSoulRuntime / getInfinSoulRuntime）
 * - registerInfinSoulRuntime：启动 Provider、绑定入站消息路由、注册生命周期清理
 * - handleInboundMessage：完全通过 channelRuntime 注入函数处理入站消息（v2.0.13+）
 * - Agent 状态通知：在 dispatchReply 前发送 processing_started，在 deliver 完成后发送 processing_completed
 */
import { createPluginRuntimeStore } from "openclaw/plugin-sdk/runtime-store";
import { getProvider } from "./channel.js";
import { ContentType } from "./internal/types.js";
import { notifyAgentStatus } from "./status-notify.js";
import { mirrorToMainSession } from './internal/mirror-session.js';
/**
 * 更准确的 Markdown 检测函数。
 *
 * 旧正则 `/[*_#\[]|```/` 会将普通文本中的孤立 `*` 或 `_` 误判为 Markdown。
 * 此函数只匹配常见 Markdown 结构模式，显著降低误判率。
 */
function looksLikeMarkdown(text) {
    // 检测常见 Markdown 模式：加粗、标题、代码块、链接、列表、管道表格分隔行等
    // 管道表格签名：形如 `|---|:---:|---:|` 的分隔行（冒号可选、前后可有空格与外侧管道）
    return /(\*\*.+?\*\*|__.+?__|#{1,6}\s|```[\s\S]*?```|\[.+?\]\(.+?\)|^\s*[-*+]\s|\n\s*\d+\.\s|\n[ \t]*\|?[ \t]*:?-+:?[ \t]*\|[ \t]*:?-+:?)/m.test(text);
}
/** 从 deliver payload 中提取 Agent 回复文本 */
function extractAgentReplyText(payload) {
    const p = payload;
    // 优先提取文本字段
    const text = p.text ?? p.body;
    if (text)
        return text;
    // 如果是纯媒体回复，提取 caption
    if (p.media?.length && p.media[0].caption)
        return p.media[0].caption;
    return undefined;
}
/** 从 deliver payload 中提取 Agent 回复的媒体URL */
function extractAgentMediaUrl(payload) {
    const p = payload;
    return p.mediaUrl ?? p.mediaUrls?.[0];
}
const CHANNEL_ID = "infinsoul";
/** 模块级去重缓存（作为网关投递层面的最后防线） */
const deliveredMessageIds = new Set();
const MAX_RUNTIME_DEDUP_SIZE = 5000;
function trackDeliveredMessageId(messageId) {
    if (deliveredMessageIds.size >= MAX_RUNTIME_DEDUP_SIZE) {
        // 简单清空策略：到达上限时重置，保留最近的去重窗口
        deliveredMessageIds.clear();
    }
    deliveredMessageIds.add(messageId);
}
// ==================== 运行时存储 ====================
const { setRuntime: setInfinSoulRuntime, getRuntime: getInfinSoulRuntime } = createPluginRuntimeStore({
    pluginId: CHANNEL_ID,
    errorMessage: "InfinSoul runtime not initialized — plugin not registered",
});
export { setInfinSoulRuntime, getInfinSoulRuntime };
// ==================== 入站消息处理函数 ====================
/**
 * 处理来自 InfinSoul 的入站消息。
 *
 * v2.0.13+: 完全不导入任何 openclaw/plugin-sdk/* 子路径，
 * 所有功能通过 channelRuntime 对象的注入方法调用：
 *   - channelRuntime.routing.resolveAgentRoute  — 解析路由
 *   - channelRuntime.session.resolveStorePath   — 解析存储路径
 *   - channelRuntime.reply.finalizeInboundContext — 构建 & 冻结消息上下文
 *   - channelRuntime.session.recordInboundSession — 记录入站会话
 *   - channelRuntime.reply.dispatchReplyWithBufferedBlockDispatcher — 分派回复
 */
export async function handleInboundMessage(msg, account, cfg, channelRuntime, logger) {
    if (msg.senderType !== 0)
        return;
    if (msg.isRecalled)
        return;
    // 消息年龄检查
    const messageTimestamp = msg.sentAt ? new Date(msg.sentAt).getTime() : Date.now();
    const maxMessageAgeSeconds = cfg.channels?.infinsoul?.maxMessageAgeSeconds ?? 300;
    const ageMs = Date.now() - messageTimestamp;
    if (ageMs > maxMessageAgeSeconds * 1000) {
        const ageSeconds = Math.round(ageMs / 1000);
        logger?.warn(`Skipping stale message ${msg.messageId} (age: ${ageSeconds}s, max: ${maxMessageAgeSeconds}s)`);
        return;
    }
    // 去重检查
    if (deliveredMessageIds.has(msg.messageId)) {
        logger?.warn(`Skipping duplicate message ${msg.messageId}`);
        return;
    }
    trackDeliveredMessageId(msg.messageId);
    try {
        logger?.info(`InfinSoul handleInbound START: msgId=${msg.messageId}, content="${(msg.content || '').slice(0, 50)}"`);
        // 步骤 1：解析路由
        logger?.info(`InfinSoul step1: resolving route...`);
        const route = channelRuntime.routing.resolveAgentRoute({
            cfg,
            channel: CHANNEL_ID,
            accountId: account.accountId ?? undefined,
            peer: { kind: "direct", id: msg.agentId },
        });
        logger?.info(`InfinSoul step1: route.agentId=${route.agentId}, sessionKey=${route.sessionKey}`);
        const sessionKey = route.sessionKey;
        // 步骤 2：解析 storePath
        const storePath = typeof channelRuntime.session.resolveStorePath === 'function'
            ? channelRuntime.session.resolveStorePath(cfg.session?.store, { agentId: route.agentId })
            : `${CHANNEL_ID}/${account.accountId ?? "default"}/${route.agentId}`;
        logger?.info(`InfinSoul step2: storePath=${storePath}`);
        // 步骤 3：构建并 finalize 消息上下文
        // 构建包含媒体信息的消息体
        let bodyText = msg.content || "";
        if (msg.mediaUrl) {
            const mediaDesc = msg.contentType === 2 ? "[用户发送了一张图片]"
                : msg.contentType === 3 ? "[用户发送了一个文件]"
                    : msg.contentType === 4 ? "[用户发送了一条语音消息]"
                        : "[用户发送了媒体内容]";
            bodyText = bodyText
                ? `${bodyText}\n${mediaDesc}\n媒体地址: ${msg.mediaUrl}`
                : `${mediaDesc}\n媒体地址: ${msg.mediaUrl}`;
        }
        const rawCtx = {
            Body: bodyText,
            RawBody: bodyText,
            BodyForAgent: bodyText,
            CommandBody: bodyText,
            BodyForCommands: bodyText,
            From: `infinsoul:${msg.agentId}`,
            To: `infinsoul:${account.accountId ?? "default"}`,
            SessionKey: sessionKey,
            AccountId: account.accountId ?? undefined,
            ChatType: "direct",
            ConversationLabel: msg.agentId,
            SenderName: msg.agentId,
            SenderId: msg.agentId,
            Provider: CHANNEL_ID,
            Surface: CHANNEL_ID,
            MessageSid: msg.messageId,
            Timestamp: msg.sentAt ? new Date(msg.sentAt).getTime() : Date.now(),
            CommandAuthorized: true,
            OriginatingChannel: CHANNEL_ID,
        };
        const ctxPayload = channelRuntime.reply.finalizeInboundContext(rawCtx);
        logger?.info(`InfinSoul step3: ctxPayload finalized`);
        // 步骤 4：记录入站会话
        await channelRuntime.session.recordInboundSession({
            storePath,
            sessionKey,
            ctx: ctxPayload,
            createIfMissing: true,
            onRecordError: (err) => {
                logger?.error(`InfinSoul session record error: ${err instanceof Error ? err.message : String(err)}`);
            },
        });
        logger?.info(`InfinSoul step4: session recorded`);
        // 步骤 5：使用 dispatchReplyWithBufferedBlockDispatcher 分派回复
        // 在 Agent 开始处理前，通知 InfinSoul Server "开始处理"
        // runId：使用 crypto.randomUUID() 生成唯一标识，用于配对开始/完成通知
        //   注：OpenClaw Channel Plugin SDK 的 deliver() 回调不直接暴露 agent runId，
        //   因此用此 plugin 生成的 runId 作为追踪标识，Server 端仅用于匹配
        //   同一轮 processing_started → processing_completed 的状态闭环。
        const runId = crypto.randomUUID();
        const conversationId = sessionKey;
        // 发送 "开始处理" 通知（静默失败，不阻塞消息流）
        notifyAgentStatus(account.serverUrl, account.apiKey, account.agentId, {
            status: "processing_started",
            conversationId,
            runId,
            timestamp: Date.now(),
        }, logger).catch((e) => {
            logger?.warn?.(`Agent status notify outer catch: ${e instanceof Error ? e.message : String(e)}`);
        });
        logger?.info(`InfinSoul step5: calling dispatchReplyWithBufferedBlockDispatcher...`);
        await channelRuntime.reply.dispatchReplyWithBufferedBlockDispatcher({
            cfg,
            ctx: ctxPayload,
            dispatcherOptions: {
                deliver: async (payload) => {
                    logger?.info(`InfinSoul deliver: called with payload keys=${Object.keys(payload).join(',')}`);
                    const p = getProvider();
                    if (!p) {
                        logger?.error(`InfinSoul deliver: provider is null!`);
                        return;
                    }
                    const reply = payload;
                    // === 跨渠道会话同步：镜像用户原始消息到 main session ===
                    if (account.crossSessionMirror !== false) {
                        try {
                            await mirrorToMainSession({
                                role: 'user',
                                messageId: msg.messageId,
                                text: bodyText,
                                mediaUrl: msg.mediaUrl,
                                mediaMime: msg.mediaMime,
                                timestamp: msg.sentAt,
                                channelRuntime,
                                sessionKey,
                                peerId: msg.agentId,
                                logger,
                                prefix: account.mirrorMessagePrefix,
                            });
                        }
                        catch (mirrorErr) {
                            logger?.warn?.(`[InfinSoul:Mirror] User mirror outer catch: ${mirrorErr instanceof Error ? mirrorErr.message : String(mirrorErr)}`);
                        }
                    }
                    // 处理内嵌媒体消息（Uint8Array 形式）
                    if (reply.media?.length) {
                        const mediaData = reply.media[0];
                        const result = await p.sendMedia(mediaData.file, mediaData.fileName, mediaData.contentType, mediaData.caption);
                        if (result.error) {
                            logger?.error(`InfinSoul 媒体消息发送失败: ${result.error}`);
                        }
                        // 发送 "处理完成" 通知（静默失败，不阻塞消息流）
                        notifyAgentStatus(account.serverUrl, account.apiKey, account.agentId, {
                            status: "processing_completed",
                            conversationId,
                            runId,
                            timestamp: Date.now(),
                        }, logger).catch((e) => {
                            logger?.warn?.(`Agent status notify outer catch: ${e instanceof Error ? e.message : String(e)}`);
                        });
                        // === 跨渠道会话同步：镜像 Agent 回复（媒体内嵌） ===
                        if (account.crossSessionMirror !== false) {
                            try {
                                const agentReplyText = extractAgentReplyText(payload);
                                if (agentReplyText) {
                                    await mirrorToMainSession({
                                        role: 'assistant',
                                        messageId: `reply-${msg.messageId}`,
                                        text: agentReplyText,
                                        mediaUrl: extractAgentMediaUrl(payload),
                                        timestamp: Date.now(),
                                        channelRuntime,
                                        sessionKey,
                                        logger,
                                    });
                                }
                            }
                            catch (mirrorErr) {
                                logger?.warn?.(`[InfinSoul:Mirror] Agent mirror outer catch: ${mirrorErr instanceof Error ? mirrorErr.message : String(mirrorErr)}`);
                            }
                        }
                        return;
                    }
                    // 处理 URL 形式的媒体（mediaUrl / mediaUrls 字段）
                    logger?.info(`InfinSoul deliver: mediaUrl=${JSON.stringify(reply.mediaUrl)}, mediaUrls=${JSON.stringify(reply.mediaUrls)}, text="${(reply.text ?? reply.body ?? '').slice(0, 80)}"`);
                    const mediaUrl = reply.mediaUrl ?? reply.mediaUrls?.[0];
                    if (mediaUrl) {
                        logger?.info(`InfinSoul deliver: detected mediaUrl=${mediaUrl}`);
                        const text = reply.text ?? reply.body;
                        try {
                            let fileData;
                            let fileName;
                            let mimeHint = '';
                            // 判断是本地文件路径还是远程 URL
                            const isLocalPath = mediaUrl.startsWith('/') || mediaUrl.startsWith('./');
                            if (isLocalPath) {
                                // 本地文件：直接读取
                                logger?.info(`InfinSoul deliver: reading local file...`);
                                // @ts-ignore - Node.js module available at runtime
                                const fs = await import('node:fs/promises');
                                const buf = await fs.readFile(mediaUrl);
                                fileData = new Uint8Array(buf);
                                fileName = mediaUrl.split('/').pop() || 'media';
                                logger?.info(`InfinSoul deliver: read local file (${fileData.length} bytes)`);
                            }
                            else {
                                // 远程 URL：fetch 下载
                                logger?.info(`InfinSoul deliver: fetching media from URL...`);
                                const resp = await fetch(mediaUrl);
                                if (!resp.ok) {
                                    throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
                                }
                                const arrayBuf = await resp.arrayBuffer();
                                fileData = new Uint8Array(arrayBuf);
                                mimeHint = resp.headers.get('content-type') ?? '';
                                logger?.info(`InfinSoul deliver: fetched media (${fileData.length} bytes)`);
                                // 从 URL 推断文件名
                                try {
                                    const urlPath = new URL(mediaUrl).pathname;
                                    fileName = decodeURIComponent(urlPath.split('/').pop() || 'media');
                                    if (!fileName || fileName === '/')
                                        fileName = 'media';
                                }
                                catch {
                                    fileName = 'media';
                                }
                            }
                            // 推断 ContentType
                            const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
                            let contentType;
                            if (mimeHint.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) {
                                contentType = ContentType.Image;
                            }
                            else if (mimeHint.startsWith('audio/') || ['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) {
                                contentType = ContentType.Voice;
                            }
                            else {
                                contentType = ContentType.File;
                            }
                            logger?.info(`InfinSoul deliver: sending media fileName=${fileName}, contentType=${contentType}, caption=${text ? `"${text.slice(0, 50)}"` : '(none)'}`);
                            const result = await p.sendMedia(fileData, fileName, contentType, text || undefined);
                            if (result.error) {
                                logger?.error(`InfinSoul deliver: media send failed — ${result.error}`);
                            }
                            else {
                                logger?.info(`InfinSoul deliver: media sent OK, msgId=${result.messageId}`);
                            }
                        }
                        catch (mediaErr) {
                            // 下载/读取失败时 fallback：将 URL 作为文本发送，确保用户能看到
                            logger?.error(`InfinSoul deliver: media fetch/read failed — ${mediaErr instanceof Error ? mediaErr.message : String(mediaErr)}`);
                            const fallbackText = text
                                ? `${text}\n[媒体文件](${mediaUrl})`
                                : `[媒体文件](${mediaUrl})`;
                            logger?.info(`InfinSoul deliver: falling back to text with URL (${fallbackText.length} chars)`);
                            const fbResult = await p.sendReply(fallbackText, ContentType.Markdown);
                            if (fbResult.error) {
                                logger?.error(`InfinSoul deliver: fallback text send failed — ${fbResult.error}`);
                            }
                        }
                        // 发送 "处理完成" 通知（静默失败，不阻塞消息流）
                        notifyAgentStatus(account.serverUrl, account.apiKey, account.agentId, {
                            status: "processing_completed",
                            conversationId,
                            runId,
                            timestamp: Date.now(),
                        }, logger).catch((e) => {
                            logger?.warn?.(`Agent status notify outer catch: ${e instanceof Error ? e.message : String(e)}`);
                        });
                        // === 跨渠道会话同步：镜像 Agent 回复（媒体 URL） ===
                        if (account.crossSessionMirror !== false) {
                            try {
                                const agentReplyText = extractAgentReplyText(payload);
                                if (agentReplyText) {
                                    await mirrorToMainSession({
                                        role: 'assistant',
                                        messageId: `reply-${msg.messageId}`,
                                        text: agentReplyText,
                                        mediaUrl: extractAgentMediaUrl(payload),
                                        timestamp: Date.now(),
                                        channelRuntime,
                                        sessionKey,
                                        logger,
                                    });
                                }
                            }
                            catch (mirrorErr) {
                                logger?.warn?.(`[InfinSoul:Mirror] Agent mirror outer catch: ${mirrorErr instanceof Error ? mirrorErr.message : String(mirrorErr)}`);
                            }
                        }
                        return;
                    }
                    const text = reply.text ?? reply.body;
                    if (!text) {
                        logger?.warn(`InfinSoul deliver: no text in payload`);
                        return;
                    }
                    const contentType = looksLikeMarkdown(text) ? 1 : 0;
                    logger?.info(`InfinSoul deliver: sending reply (${text.length} chars, contentType=${contentType})`);
                    const result = await p.sendReply(text, contentType);
                    if (result.error) {
                        logger?.error(`InfinSoul 消息发送失败: ${result.error}`);
                    }
                    else {
                        logger?.info(`InfinSoul deliver: reply sent OK, msgId=${result.messageId}`);
                    }
                    // 发送 "处理完成" 通知（静默失败，不阻塞消息流）
                    notifyAgentStatus(account.serverUrl, account.apiKey, account.agentId, {
                        status: "processing_completed",
                        conversationId,
                        runId,
                        timestamp: Date.now(),
                    }, logger).catch((e) => {
                        logger?.warn?.(`Agent status notify outer catch: ${e instanceof Error ? e.message : String(e)}`);
                    });
                    // === 跨渠道会话同步：镜像 Agent 回复（纯文本） ===
                    if (account.crossSessionMirror !== false) {
                        try {
                            const agentReplyText = extractAgentReplyText(payload);
                            if (agentReplyText) {
                                await mirrorToMainSession({
                                    role: 'assistant',
                                    messageId: `reply-${msg.messageId}`,
                                    text: agentReplyText,
                                    mediaUrl: extractAgentMediaUrl(payload),
                                    timestamp: Date.now(),
                                    channelRuntime,
                                    sessionKey,
                                    logger,
                                });
                            }
                        }
                        catch (mirrorErr) {
                            logger?.warn?.(`[InfinSoul:Mirror] Agent mirror outer catch: ${mirrorErr instanceof Error ? mirrorErr.message : String(mirrorErr)}`);
                        }
                    }
                },
                onError: (err, info) => {
                    logger?.error(`InfinSoul delivery 错误 (${info.kind}): ${err instanceof Error ? err.message : String(err)}`);
                    // 发送 "处理错误" 通知（静默失败，不阻塞消息流）
                    notifyAgentStatus(account.serverUrl, account.apiKey, account.agentId, {
                        status: "error",
                        conversationId,
                        runId,
                        timestamp: Date.now(),
                    }, logger).catch((e) => {
                        logger?.warn?.(`Agent status notify outer catch: ${e instanceof Error ? e.message : String(e)}`);
                    });
                },
            },
        });
        logger?.info(`InfinSoul step5: dispatchReply completed`);
    }
    catch (err) {
        if (err instanceof TypeError) {
            logger?.error(`InfinSoul 入站消息路由类型错误: ${err.message}`);
        }
        else if (err instanceof Error) {
            logger?.error(`InfinSoul 入站消息路由失败: ${err.message}`);
        }
        else {
            logger?.error(`InfinSoul 入站消息路由未知错误: ${String(err)}`);
        }
    }
}
// ==================== 运行时注册函数 ====================
/**
 * InfinSoul 运行时注册
 *
 * 供 OpenClaw 在插件注册时调用，仅做日志输出。
 * Provider 的实际启动和停止现在由 gateway.startAccount 管理。
 */
export function registerInfinSoulRuntime(api) {
    api.logger.info(`InfinSoul Channel 已注册`);
}
//# sourceMappingURL=runtime.js.map