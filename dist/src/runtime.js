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
const CHANNEL_ID = "infinsoul";
/** 模块级去重缓存（作为网关投递层面的最后防线） */
const deliveredMessageIds = new Set();
/** dmScope 告警标志（仅告警一次，避免每条消息重复输出） */
let dmScopeWarned = false;
const MAX_RUNTIME_DEDUP_SIZE = 5000;
function trackDeliveredMessageId(messageId) {
    if (deliveredMessageIds.size >= MAX_RUNTIME_DEDUP_SIZE) {
        // 简单清空策略：到达上限时重置，保留最近的去重窗口
        deliveredMessageIds.clear();
    }
    deliveredMessageIds.add(messageId);
}
/**
 * deliver/hook 双路去重缓存。
 *
 * 问题背景（P8）：
 *   当 dmScope=main 时，App 触发的对话会经过两条路径调用 sendReply：
 *     1. deliver 回调路径（dispatchReplyWithBufferedBlockDispatcher）
 *     2. before_message_write hook 路径（拦截 main session 的 assistant 写入）
 *   二者相互不感知，导致 App 收到两条相同的回复消息。
 *
 * 修复策略：
 *   - deliver 路径发送成功后，将消息内容前缀（200 字符）作为 key 写入此 Map，记录时间戳
 *   - before_message_write hook 发送前检查：若内容前缀命中且在 DEDUP_WINDOW_MS 内，跳过
 *   - Map 在超出 MAX_DEDUP_SIZE 时清空（避免内存泄漏）
 */
const recentDeliveredContents = new Map();
const DEDUP_WINDOW_MS = 5_000;
const MAX_DEDUP_SIZE = 200;
function makeContentKey(text) {
    return text.slice(0, 200);
}
/** deliver 路径：记录已发送内容（发送成功后调用） */
function markDelivered(text) {
    if (recentDeliveredContents.size >= MAX_DEDUP_SIZE) {
        recentDeliveredContents.clear();
    }
    recentDeliveredContents.set(makeContentKey(text), Date.now());
}
/** hook 路径：检查是否已被 deliver 路径发送过（命中则应跳过） */
function wasRecentlyDelivered(text) {
    const key = makeContentKey(text);
    const ts = recentDeliveredContents.get(key);
    if (ts === undefined)
        return false;
    if (Date.now() - ts > DEDUP_WINDOW_MS) {
        recentDeliveredContents.delete(key);
        return false;
    }
    return true;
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
    // dmScope 配置检查（仅告警一次）
    if (!dmScopeWarned) {
        const dmScope = cfg.session?.dmScope;
        if (dmScope && dmScope !== "main") {
            logger?.warn(`[InfinSoul] session.dmScope 当前为 "${dmScope}"（非 "main"）。` +
                `InfinSoul 消息将不会进入 main session，Web UI 将看不到 App 的对话。` +
                `建议在 openclaw.json 中设置 session.dmScope = "main"。`);
        }
        dmScopeWarned = true;
    }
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
        // ── main session 整合：当 dmScope === "main" 时强制路由到主会话 ──
        const dmScope = cfg.session?.dmScope;
        const forceMainSession = dmScope === 'main';
        const sessionKey = forceMainSession ? 'agent:main:main' : route.sessionKey;
        // senderLabel: 优先 channels.infinsoul.senderLabel → agentName → 默认 'InfinSoul App'
        const channelCfg = cfg.channels?.['infinsoul'];
        const senderLabel = channelCfg?.senderLabel
            || channelCfg?.agentName
            || 'InfinSoul App';
        if (forceMainSession) {
            logger?.info(`[InfinSoul] dmScope=main → forced sessionKey=agent:main:main (senderLabel=${senderLabel})`);
        }
        // 步骤 2：解析 storePath
        const storePath = typeof channelRuntime.session.resolveStorePath === 'function'
            ? channelRuntime.session.resolveStorePath(cfg.session?.store, { agentId: route.agentId })
            : `${CHANNEL_ID}/${account.accountId ?? "default"}/${route.agentId}`;
        logger?.info(`InfinSoul step2: storePath=${storePath}`);
        // 步骤 3：构建并 finalize 消息上下文
        // P3：构建结构化媒体上下文（图片+文字复合消息）
        //     通过 MediaUrl/MediaType 字段传递给 OpenClaw，让多模态 AI 能直接消费原生媒体。
        // P9：媒体附件 Markdown 兜底（修复 "图片+文字" / "文件+文字" 复合消息丢字段问题）
        //     部分 OpenClaw 版本 / AI 模型仅读取 ctx.Body，不读取 ctx.MediaUrl，
        //     会导致用户发送的复合消息只有文字或只有附件被 AI 感知，另一半被丢弃。
        //     此步骤将媒体链接以 Markdown 形式合入 Body，使任何 AI 都能同时看到文字与附件；
        //     ctx.MediaUrl/MediaType 仍保留，对多模态 AI 完全兼容。
        let bodyText = msg.content || "";
        // 推断媒体 MIME 类型（优先使用 Server 提供的 mediaMime，否则按 contentType 推断）
        let mediaUrl;
        let mediaType;
        if (msg.mediaUrl) {
            mediaUrl = msg.mediaUrl;
            if (msg.mediaMime) {
                mediaType = msg.mediaMime;
            }
            else if (msg.contentType === 2) {
                mediaType = 'image/jpeg'; // Image：默认 jpeg，OpenClaw 会按实际内容处理
            }
            else if (msg.contentType === 3) {
                mediaType = 'application/octet-stream'; // File
            }
            else if (msg.contentType === 4) {
                mediaType = 'audio/mpeg'; // Voice：默认 mpeg
            }
            // P9：构造 Markdown 兜底链接并合入 bodyText
            //   设计目标：让 "图片+文字" / "文件+文字" 复合消息在 ctx.Body 里同时呈现
            //   两部分内容，避免任何只读 Body 不读 MediaUrl 的 AI 模型丢字段。
            const userText = bodyText.trim();
            const isImage = msg.contentType === 2;
            const isVoice = msg.contentType === 4;
            const isFile = msg.contentType === 3;
            // App 在用户未输入 caption 时会把 fileName 塞进 content（兜底行为），
            // 这种字符串本身不是真实的文字内容，需要识别并避免重复呈现。
            // 判定：无空格 + 含扩展名（1~10 个字母数字），如 "image.jpg" / "contract.pdf"。
            const looksLikeFileName = /^[^\s\/\\]+\.[a-zA-Z0-9]{1,10}$/.test(userText);
            // 推导 link label：
            //   - 图片：固定 "image"（多模态 AI 仅需识别它是图片）
            //   - 语音：固定 "voice"
            //   - 文件：优先用 userText（若像文件名）；否则从 mediaUrl 尾段提取真实文件名（含扩展名）
            let linkLabel;
            if (isImage) {
                linkLabel = 'image';
            }
            else if (isVoice) {
                linkLabel = 'voice';
            }
            else if (isFile && looksLikeFileName) {
                linkLabel = userText;
            }
            else {
                const urlTail = mediaUrl.split('?')[0].split('/').pop() ?? '';
                try {
                    linkLabel = decodeURIComponent(urlTail) || 'file';
                }
                catch {
                    linkLabel = urlTail || 'file';
                }
            }
            const attachmentMd = isImage
                ? `![${linkLabel}](${mediaUrl})`
                : `[${linkLabel}](${mediaUrl})`;
            // 是否抑制 userText：
            //   - 语音：永远抑制（content="voice:1234ms" 是内部格式）
            //   - 文件：当 userText === linkLabel（即就是文件名本身）时抑制，避免重复
            //   - 图片：当 userText 看起来是图片文件名（App 兜底）时抑制
            const suppressUserText = isVoice
                || (isFile && userText === linkLabel)
                || (isImage && looksLikeFileName);
            if (suppressUserText || !userText) {
                bodyText = attachmentMd;
            }
            else {
                bodyText = `${userText}\n\n${attachmentMd}`;
            }
        }
        logger?.info(`InfinSoul step3-pre: bodyText="${bodyText.slice(0, 80)}", mediaUrl=${mediaUrl ?? '(none)'}, mediaType=${mediaType ?? '(none)'}`);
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
            ConversationLabel: forceMainSession ? 'main' : msg.agentId,
            // P7：SenderName fallback 链：msg.senderDisplayName → senderLabel (cfg) → agentId
            // senderDisplayName 由 InfinSoul Server 注入（Server 支持后生效），表示 App 用户的真实名称
            SenderName: forceMainSession
                ? (msg.senderDisplayName?.trim() || senderLabel)
                : msg.agentId,
            SenderId: forceMainSession ? 'infinsoul-app' : msg.agentId,
            Provider: CHANNEL_ID,
            Surface: CHANNEL_ID,
            MessageSid: msg.messageId,
            Timestamp: msg.sentAt ? new Date(msg.sentAt).getTime() : Date.now(),
            CommandAuthorized: true,
            OriginatingChannel: CHANNEL_ID,
        };
        // P3：注入结构化媒体字段（图片/文件/语音）
        // OpenClaw 框架会通过 MediaUrl + MediaType 将媒体内容传递给 AI，
        // 使 AI 能正确处理图片识别、文件分析等多模态任务，
        // 而不是只看到 "[用户发送了一张图片]" 这样的纯文本描述。
        if (mediaUrl) {
            rawCtx['MediaUrl'] = mediaUrl;
            if (mediaType)
                rawCtx['MediaType'] = mediaType;
        }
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
                    // 处理内嵌媒体消息（Uint8Array 形式）
                    if (reply.media?.length) {
                        const mediaData = reply.media[0];
                        const caption = mediaData.caption;
                        // P8 双向去重：先检查 hook 是否已发送
                        if (caption && wasRecentlyDelivered(caption)) {
                            logger?.info(`deliver 内嵌媒体跳过重复（hook 已发送）`);
                            return;
                        }
                        if (caption)
                            markDelivered(caption);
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
                        return;
                    }
                    // 处理 URL 形式的媒体（mediaUrl / mediaUrls 字段）
                    logger?.info(`InfinSoul deliver: mediaUrl=${JSON.stringify(reply.mediaUrl)}, mediaUrls=${JSON.stringify(reply.mediaUrls)}, text="${(reply.text ?? reply.body ?? '').slice(0, 80)}"`);
                    const mediaUrl = reply.mediaUrl ?? reply.mediaUrls?.[0];
                    if (mediaUrl) {
                        logger?.info(`InfinSoul deliver: detected mediaUrl=${mediaUrl}`);
                        const text = reply.text ?? reply.body;
                        // P8 双向去重：先检查 hook 是否已发送
                        if (text && wasRecentlyDelivered(text)) {
                            logger?.info(`deliver URL媒体跳过重复（hook 已发送）`);
                            return;
                        }
                        if (text)
                            markDelivered(text);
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
                            // P8 双向去重：fallback 文本也需检查
                            if (wasRecentlyDelivered(fallbackText)) {
                                logger?.info(`deliver fallback跳过重复（hook 已发送）`);
                                return;
                            }
                            markDelivered(fallbackText);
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
                        return;
                    }
                    const text = reply.text ?? reply.body;
                    if (!text) {
                        logger?.warn(`InfinSoul deliver: no text in payload`);
                        return;
                    }
                    // P8 双向去重：先检查 hook 是否已发送
                    if (wasRecentlyDelivered(text)) {
                        logger?.info(`deliver 文本跳过重复（hook 已发送）`);
                        return;
                    }
                    // 先标记再发送，防止 await 期间 hook 抢先发出
                    markDelivered(text);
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
 * 供 OpenClaw 在插件注册时调用：
 * - 日志输出
 * - 注册 before_message_write hook（出站回复转发到 InfinSoul App）
 *
 * 出站转发逻辑：
 *   当 dmScope === "main" 时，所有 main session 中 assistant 角色的消息都需要
 *   同步转发到 InfinSoul App，否则 Web UI 产生的回复不会出现在手机上。
 *
 *   注意：before_message_write 是同步 hook，不能 await。
 *   provider.sendReply() 异步调用以 fire-and-forget 方式运行，错误静默处理。
 *
 *   去重：deliver 回调（InfinSoul App → Agent 路径）和此 hook（Web UI → App 路径）
 *   都会调用 sendReply。为避免重复，deliver 路径在收到消息时将 messageId 加入
 *   recentDeliveredRunIds，hook 检查该集合并跳过已发送的轮次。
 *   由于 deliver 路径的 runId 与消息轮次绑定，而 hook 基于 sessionKey 全局拦截，
 *   此处采用简单策略：通过消息内容哈希去重（窗口 5 秒）。
 */
export function registerInfinSoulRuntime(api) {
    api.logger.info(`InfinSoul Channel 已注册`);
    // ── 出站转发 hook：将 main session 的 assistant 回复推送到 InfinSoul App ──
    api.on('before_message_write', (event, ctx) => {
        // 只处理 agent:main:main 会话
        const sessionKey = ctx.sessionKey ?? event.sessionKey;
        if (sessionKey !== 'agent:main:main')
            return;
        // 只处理 assistant 消息
        const msg = event.message;
        if (msg?.role !== 'assistant')
            return;
        // 检查 dmScope 配置（通过 api.config 获取当前配置）
        const cfg = api.config;
        const dmScope = cfg?.session?.dmScope;
        if (dmScope !== 'main')
            return;
        // 提取文本内容
        let text;
        if (typeof msg.content === 'string') {
            text = msg.content;
        }
        else if (Array.isArray(msg.content)) {
            // content 块数组：取所有 text 类型块拼接
            text = msg.content
                .filter((block) => block?.type === 'text' && typeof block?.text === 'string')
                .map((block) => block.text)
                .join('\n');
        }
        if (!text?.trim())
            return;
        // P8 双向去重：先检查 deliver 是否已发送
        if (wasRecentlyDelivered(text)) {
            api.logger.info(`[InfinSoul] before_message_write 跳过重复内容（deliver 路径已发送）`);
            return;
        }
        // 自标记：防止 deliver 路径在 await 期间重复发送
        markDelivered(text);
        // fire-and-forget：异步转发，不阻塞同步 hook
        const p = getProvider();
        if (!p)
            return;
        const contentType = looksLikeMarkdown(text) ? 1 : 0;
        p.sendReply(text, contentType).catch((err) => {
            // 静默失败，不影响主流程
            api.logger.warn(`[InfinSoul] before_message_write 转发失败: ${err instanceof Error ? err.message : String(err)}`);
        });
    });
}
//# sourceMappingURL=runtime.js.map