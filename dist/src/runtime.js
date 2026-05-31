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
import { ContentType, inferMimeType } from './internal/types.js';
import { downloadMediaAsBuffer, saveToWorkspace } from './internal/media-processor.js';
import { notifyAgentStatus } from "./status-notify.js";
import { homedir } from 'node:os';
import { join } from 'node:path';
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
/** 模块级 workspace 目录，供 handleInboundMessage 中保存媒体文件使用 */
let _workspaceDir = '';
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
// ==================== Tool Call 摘要去重 ====================
/** Tool Call 摘要去重缓存（与文本去重独立） */
const recentToolCallNames = new Map();
const TOOL_DEDUP_WINDOW_MS = 5_000;
const MAX_TOOL_DEDUP_SIZE = 200;
function wasToolCallRecentlySent(toolName) {
    const ts = recentToolCallNames.get(toolName);
    if (ts === undefined)
        return false;
    if (Date.now() - ts > TOOL_DEDUP_WINDOW_MS) {
        recentToolCallNames.delete(toolName);
        return false;
    }
    return true;
}
function markToolCallSent(toolName) {
    if (recentToolCallNames.size >= MAX_TOOL_DEDUP_SIZE) {
        recentToolCallNames.clear();
    }
    recentToolCallNames.set(toolName, Date.now());
}
// ==================== 大文件出站回退 ====================
/** SignalR 大消息体安全阈值：超过此大小的文件走 REST 直传 + 引用消息路径 */
const LARGE_FILE_THRESHOLD = 4 * 1024 * 1024; // 4 MB
/**
 * 出站媒体发送：自动根据文件大小选择传输路径。
 *
 * - 小文件（≤ 4 MB）：走 Provider.sendMedia() 正常路径（REST 上传 + SignalR 元数据）
 * - 大文件（> 4 MB）：REST 直传上传 + sendMediaByReference（仅发轻量元数据消息），
 *   避免大消息体触发 SignalR ~6 MB 单条消息上限
 */
/** 剥离 OpenClaw workspace 的 ---UUID 后缀，还原原始文件名 */
function stripWorkspaceUUID(fileName) {
    // 匹配: name---xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.ext
    return fileName.replace(/---[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\.[^.]+$)/i, '');
}
async function outboundSendMedia(file, fileName, contentType, caption, account, logger) {
    const p = getProvider();
    if (!p) {
        return { messageId: '', timestamp: new Date().toISOString(), error: 'provider not initialized' };
    }
    const fileSize = file.byteLength ?? file.length;
    // 小文件：走正常路径
    if (fileSize <= LARGE_FILE_THRESHOLD) {
        return p.sendMedia(file, fileName, contentType, caption);
    }
    // 大文件：REST 直传上传 + 引用消息
    const sizeMB = (fileSize / 1024 / 1024).toFixed(2);
    logger?.info(`Large file (${sizeMB} MB) exceeding SignalR safety threshold, using REST direct upload fallback`);
    try {
        const url = `${account.serverUrl}/api/media/upload`;
        const form = new FormData();
        const fileObj = new File([file], fileName, { type: inferMimeType(fileName) });
        form.append('file', fileObj);
        const resp = await fetch(url, {
            method: 'POST',
            headers: { 'X-Api-Key': account.apiKey },
            body: form,
        });
        if (!resp.ok) {
            const errBody = await resp.text().catch(() => '');
            logger?.error(`REST direct upload failed: HTTP ${resp.status} ${errBody}`);
            return { messageId: '', timestamp: new Date().toISOString(), error: `REST upload failed: HTTP ${resp.status}` };
        }
        const uploadResult = (await resp.json());
        logger?.info(`REST direct upload succeeded: mediaUrl=${uploadResult.mediaUrl}, size=${uploadResult.mediaBytes} bytes`);
        // 通过轻量 SignalR 消息发送媒体引用（不含文件体）
        return p.sendMediaByReference(uploadResult.mediaUrl, uploadResult.mediaBytes, uploadResult.mediaMime, contentType, caption, fileName);
    }
    catch (err) {
        logger?.error(`REST direct upload fallback failed: ${err instanceof Error ? err.message : String(err)}`);
        return { messageId: '', timestamp: new Date().toISOString(), error: `REST upload fallback failed: ${err instanceof Error ? err.message : String(err)}` };
    }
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
        // 本地工作区文件路径 — 供 Web UI extractImages/extractTranscriptAttachments 直接读取
        // OpenClaw 框架标准模式：同时设置单数（供 framework staging）和复数数组（供 Web UI 渲染）
        // see: channels/turn/context.ts:162-167
        let mediaPath;
        let mediaPaths;
        let mediaTypes;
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
            // 下载附件并保存到 workspace → 通过 MediaPaths/MediaTypes 交付 Web UI
            // Web UI 的 extractImages() / extractTranscriptAttachments() 直接从
            // 存储消息的 MediaPaths/MediaTypes 字段读取媒体文件，
            // 无需依赖 Body 文本中的数据嵌入（data URL 或 MEDIA: token）。
            const userText = bodyText.trim();
            const isImage = msg.contentType === 2;
            const isVoice = msg.contentType === 4;
            const isFile = msg.contentType === 3;
            // App 在用户未输入 caption 时会把 fileName 塞进 content（兜底行为），
            // 这种字符串本身不是真实的文字内容，需要识别并避免重复呈现。
            // 判定：无空格 + 含扩展名（1~10 个字母数字），如 "image.jpg" / "contract.pdf"。
            const looksLikeFileName = /^[^\s\/\\]+\.[a-zA-Z0-9]{1,10}$/.test(userText);
            // 是否抑制 userText：
            //   - 语音：永远抑制（content="voice:1234ms" 是内部格式）
            //   - 文件：当 userText 看起来是文件名时抑制，避免重复
            //   - 图片：当 userText 看起来是图片文件名（App 兜底）时抑制
            const suppressUserText = isVoice
                || (isFile && looksLikeFileName)
                || (isImage && looksLikeFileName);
            try {
                const downloaded = await downloadMediaAsBuffer(mediaUrl, account.apiKey);
                // 保存到 workspace（框架 staging 需要绝对路径）
                // 文件名：优先 mediaFileName（Server 迁移后），兜底从 content 提取（App 兜底行为）
                // 扩展名：优先 mediaMime（上传时记录的准确 MIME），兜底下载响应 Content-Type
                const effectiveMime = msg.mediaMime ?? downloaded.mime;
                const effectiveFileName = msg.mediaFileName ?? (looksLikeFileName ? userText : undefined);
                const relativePath = await saveToWorkspace(downloaded.data, effectiveMime, _workspaceDir, effectiveFileName);
                const absolutePath = join(_workspaceDir, relativePath);
                // 标准 Channel 模式：同时设置单数和复数形式
                // - 单数 MediaPath/MediaType：供 framework staging (stage-sandbox-media.ts)
                // - 复数 MediaPaths/MediaTypes：供 Web UI (extractImages/extractTranscriptAttachments)
                mediaPath = absolutePath;
                mediaPaths = [absolutePath];
                mediaTypes = [downloaded.mime];
                // 覆盖 mediaType 为实际下载的 MIME（比 contentType 推断更准确）
                mediaType = downloaded.mime;
            }
            catch (downloadErr) {
                // 下载失败降级：不阻塞消息，mediaUrl 保留供 AI 尝试直接访问
                logger?.warn(`Media download failed for ${mediaUrl}: ${downloadErr.message}`);
            }
            // Body：只保留用户真实文本，不在 Body 中嵌入 data URL 或 MEDIA: token
            if (suppressUserText || !userText) {
                bodyText = "";
            }
            // 否则保持 bodyText = userText（用户真实输入）
        }
        logger?.info(`InfinSoul step3-pre: bodyText="${bodyText.slice(0, 80)}", mediaUrl=${mediaUrl ?? '(none)'}, mediaType=${mediaType ?? '(none)'}, mediaPath=${mediaPath ?? '(none)'}`);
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
            // 媒体字段 — 标准 Channel 模式 (see: channels/turn/context.ts:162-167)
            // MediaUrl：供 AI prompt 处理多模态内容
            // MediaPath/MediaPaths + MediaType/MediaTypes：供 Web UI 渲染媒体文件
            MediaUrl: mediaUrl,
            MediaType: mediaType,
            MediaPath: mediaPath,
            MediaPaths: mediaPaths,
            MediaTypes: mediaTypes,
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
                        // 扩展名推断 contentType：OpenClaw 传入的 mediaData.contentType 可能是 File(3)
                        // 而非实际类型（如音频应为 Voice(4)），通过文件扩展名修正
                        const ext = mediaData.fileName.split('.').pop()?.toLowerCase() ?? '';
                        const contentType = (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) ? ContentType.Image
                            : (['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) ? ContentType.Voice
                                : mediaData.contentType;
                        const result = await outboundSendMedia(mediaData.file, stripWorkspaceUUID(mediaData.fileName), contentType, mediaData.caption, account, logger);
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
                                fileName = stripWorkspaceUUID(mediaUrl.split('/').pop() || 'media');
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
                                    fileName = stripWorkspaceUUID(decodeURIComponent(urlPath.split('/').pop() || 'media'));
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
                            const result = await outboundSendMedia(fileData, fileName, contentType, text || undefined, account, logger);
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
                    // ── 文本中的文件链接检测（代理工具生成的文本回复） ──
                    // 当 deliver 回调收到不含 mediaUrl 的文本回复时，检测其中是否包含
                    // Markdown 文件链接 [文件名](路径或URL)。若匹配到本地文件路径或远程
                    // 下载链接，则下载/读取文件，以 ContentType=File 发送到 App。
                    const fileLinkText = reply.text ?? reply.body;
                    if (fileLinkText?.trim()) {
                        // 匹配 Markdown 文件链接格式: [任意非空文件名](任意非空路径/URL)
                        const mdLinkRe = /\[([^\]]+?)\]\((\S+?)\)/;
                        const linkMatch = mdLinkRe.exec(fileLinkText);
                        if (linkMatch) {
                            const linkFileName = linkMatch[1];
                            let linkTarget = linkMatch[2];
                            logger?.info(`InfinSoul deliver: detected file link in text: [${linkFileName}](${linkTarget})`);
                            // 将链接之外的文本作为 caption
                            let caption = fileLinkText.replace(mdLinkRe, '').trim();
                            if (!caption || caption === linkFileName)
                                caption = linkFileName;
                            try {
                                let fileData;
                                const isLocalPath = linkTarget.startsWith('/') || linkTarget.startsWith('./');
                                if (isLocalPath) {
                                    // 本地文件：直接读取
                                    // @ts-ignore - Node.js module available at runtime
                                    const fs = await import('node:fs/promises');
                                    const buf = await fs.readFile(linkTarget);
                                    fileData = new Uint8Array(buf);
                                    logger?.info(`InfinSoul deliver: read local file from text link (${fileData.length} bytes)`);
                                }
                                else {
                                    // 远程 URL：fetch 下载
                                    const resp = await fetch(linkTarget);
                                    if (!resp.ok)
                                        throw new Error(`HTTP ${resp.status}`);
                                    const ab = await resp.arrayBuffer();
                                    fileData = new Uint8Array(ab);
                                    logger?.info(`InfinSoul deliver: fetched file from text link (${fileData.length} bytes)`);
                                }
                                const ext = linkFileName.split('.').pop()?.toLowerCase() ?? '';
                                const ct = (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) ? ContentType.Image
                                    : (['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'].includes(ext)) ? ContentType.Voice
                                        : ContentType.File;
                                // P8 去重：用 caption 标记已发送
                                if (caption && wasRecentlyDelivered(caption)) {
                                    logger?.info(`deliver text-link文件跳过重复（hook 已发送）`);
                                    return;
                                }
                                if (caption)
                                    markDelivered(caption);
                                const sendResult = await outboundSendMedia(fileData, stripWorkspaceUUID(linkFileName), ct, caption, account, logger);
                                if (sendResult.error) {
                                    logger?.error(`InfinSoul deliver: text-link file send failed — ${sendResult.error}`);
                                    // 降级：回退到原文本
                                    const fallbackText = fileLinkText;
                                    if (!wasRecentlyDelivered(fallbackText)) {
                                        markDelivered(fallbackText);
                                        await p.sendReply(fallbackText, ContentType.Markdown);
                                    }
                                }
                            }
                            catch (err) {
                                logger?.error(`InfinSoul deliver: text-link file process failed — ${err instanceof Error ? err.message : String(err)}`);
                                // 降级：回退到原文本
                                if (!wasRecentlyDelivered(fileLinkText)) {
                                    markDelivered(fileLinkText);
                                    await p.sendReply(fileLinkText, ContentType.Markdown);
                                }
                            }
                            // 发送 "处理完成" 通知
                            notifyAgentStatus(account.serverUrl, account.apiKey, account.agentId, { status: "processing_completed", conversationId, runId, timestamp: Date.now() }, logger).catch((e) => {
                                logger?.warn?.(`Agent status notify outer catch: ${e instanceof Error ? e.message : String(e)}`);
                            });
                            return;
                        }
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
 * 出站转发双路径架构（dmScope=main 时）：
 *   当 dmScope === "main" 时，assistant 回复需要同步到 InfinSoul App，
 *   否则 Web UI 产生的回复不会出现在手机上。出站通过两条路径协同完成：
 *
 *   路径 A — deliver 回调（异步）：
 *     由 dispatchReplyWithBufferedBlockDispatcher 触发，处理 InfinSoul App
 *     消息触发的 AI 回复。支持文本、内嵌媒体、URL 媒体三种负载。
 *     大文件（> 4 MB）自动走 REST 直传 + 引用消息路径。
 *
 *   路径 B — before_message_write hook（同步，fire-and-forget）：
 *     拦截 main session 中所有 assistant 消息的文本部分并转发。
 *     主要覆盖 Web UI 产生的回复（不经过 deliver 回调）。
 *     仅处理文本，不处理媒体（同步 hook 无法执行异步上传）。
 *     媒体出站由 deliver 回调或 channel.ts outbound sendMedia handler 负责。
 *
 *   P8 内容去重（5 秒窗口）防止两条路径重复发送同一段文本：
 *     deliver 路径先 markDelivered() 再 await 发送，
 *     hook 路径 wasRecentlyDelivered() 检查后跳过。
 */
export function registerInfinSoulRuntime(api) {
    api.logger.info(`InfinSoul Channel 已注册`);
    // 解析 workspace 目录，供入站媒体文件保存使用
    try {
        const agentId = api.config?.session?.agentId || 'main';
        _workspaceDir = api.runtime.agent.resolveAgentWorkspaceDir(api.config, agentId);
        api.logger.info(`InfinSoul workspaceDir resolved: ${_workspaceDir}`);
    }
    catch (err) {
        // resolveAgentWorkspaceDir 失败时使用默认路径
        _workspaceDir = join(homedir(), '.openclaw', 'workspace');
        api.logger.warn(`InfinSoul workspaceDir fallback to ${_workspaceDir}: ${err instanceof Error ? err.message : String(err)}`);
    }
    // ── 出站转发 hook：将 main session 的 assistant 回复推送到 InfinSoul App ──
    //
    // 双路径设计说明（hook + deliver）：
    //   本 hook 与 deliver 回调构成出站转发的双路径，两者协同工作：
    //
    //   1. deliver 回调：处理 InfinSoul App 消息触发的 AI 回复，支持文本+媒体完整转发。
    //      由 dispatchReplyWithBufferedBlockDispatcher 触发，是异步回调。
    //
    //   2. before_message_write hook：拦截 main session 中所有 assistant 消息的文本部分，
    //      转发到 InfinSoul App。这是为了覆盖 Web UI 产生的回复（不经过 deliver 回调），
    //      确保手机端能看到 Web 端的对话。本 hook 仅处理文本，不处理媒体——
    //      因为 hook 是同步的，不能执行异步上传操作；媒体的出站由 deliver 回调
    //      或 channel.ts 的 outbound sendMedia handler 负责。
    //
    //   P8 内容去重（5 秒窗口）防止两条路径重复发送同一段文本：
    //   deliver 路径先 markDelivered() 再 await 发送，hook 路径 wasRecentlyDelivered() 检查跳过。
    //
    //   已知局限：Web UI 对话中 AI 生成的媒体（如图片/音频）不会通过 hook 转发，
    //   需依赖 channel.ts 的 outbound sendMedia handler 处理。若该 handler 未被触发，
    //   则 App 端只收到文本、不收到媒体——这是当前架构的已知取舍。
    //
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
        // ── 文本转发（现有逻辑） ──
        if (text?.trim()) {
            // P8 双向去重：先检查 deliver 是否已发送
            if (wasRecentlyDelivered(text)) {
                api.logger.info(`[InfinSoul] before_message_write 跳过重复内容（deliver 路径已发送）`);
            }
            else {
                // 自标记：防止 deliver 路径在 await 期间重复发送
                markDelivered(text);
                // fire-and-forget：异步转发，不阻塞同步 hook
                const p = getProvider();
                if (p) {
                    const contentType = looksLikeMarkdown(text) ? 1 : 0;
                    p.sendReply(text, contentType).catch((err) => {
                        // 静默失败，不影响主流程
                        api.logger.warn(`[InfinSoul] before_message_write 转发失败: ${err instanceof Error ? err.message : String(err)}`);
                    });
                }
            }
        }
        // ── Tool Call 摘要转发（新增） ──
        // 从 content 数组中提取 tool_call 块，将 tool_name 作为消息内容发送给 App。
        // App 端根据 tool_name（英文标识符）做本地化展示。
        if (Array.isArray(msg.content)) {
            const toolCalls = msg.content
                .filter((block) => block?.type === 'toolCall' || block?.type === 'tool_use' || block?.type === 'function_call');
            for (const tc of toolCalls) {
                const toolName = tc?.tool_name || tc?.name;
                if (!toolName || typeof toolName !== 'string')
                    continue;
                // 去重：同一 tool_name 在 5 秒内不重复发送
                if (wasToolCallRecentlySent(toolName))
                    continue;
                markToolCallSent(toolName);
                const tp = getProvider();
                if (tp) {
                    tp.sendReply(toolName, ContentType.ToolCall).catch((err) => {
                        api.logger.warn(`[InfinSoul] tool_call 摘要转发失败 (${toolName}): ${err instanceof Error ? err.message : String(err)}`);
                    });
                }
            }
        }
    });
}
//# sourceMappingURL=runtime.js.map