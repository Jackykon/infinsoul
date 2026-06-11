/**
 * InfinSoul Channel Plugin — 核心实现
 *
 * 单层 OpenClaw Extension 架构：所有 Provider 逻辑内联在 src/internal/ 中，
 * 不依赖外部 @infinsoul/channel 包。
 */
import { createChatChannelPlugin, createChannelPluginBase, buildChannelOutboundSessionRoute, } from "openclaw/plugin-sdk/channel-core";
import { InfinSoulChannelProvider } from "./internal/provider.js";
import { pairingWithRetry } from "./internal/pairing.js";
import { getInfinSoulRuntime } from "./runtime.js";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
const DEFAULT_SERVER_URL = "https://dev.infinsoul.com";
// ==================== 运行时 Provider 存储 ====================
let provider = null;
export function getProvider() {
    return provider;
}
export async function startProvider(account, callbacks) {
    if (provider) {
        await provider.stop();
    }
    provider = new InfinSoulChannelProvider({
        serverUrl: account.serverUrl,
        agentId: account.agentId,
        apiKey: account.apiKey,
        rejectUnauthorized: account.rejectUnauthorized,
        autoMarkRead: account.autoMarkRead,
        logLevel: account.logLevel,
    }, callbacks);
    await provider.start();
}
export async function stopProvider() {
    if (provider) {
        await provider.stop();
        provider = null;
    }
}
// ==================== 账号解析 ====================
async function resolveAccount(cfg, accountId) {
    const section = cfg.channels?.["infinsoul"];
    const hasServerUrl = Boolean(section?.serverUrl);
    const hasAgentId = Boolean(section?.agentId);
    const hasApiKey = Boolean(section?.apiKey);
    const rejectUnauthorized = section?.rejectUnauthorized ?? true;
    // 情况1：三个必填项齐全 → 走现有逻辑（向后兼容）
    if (section && hasServerUrl && hasAgentId && hasApiKey) {
        return {
            accountId: accountId ?? null,
            serverUrl: section.serverUrl,
            agentId: section.agentId,
            apiKey: section.apiKey,
            agentName: section.agentName ?? "",
            rejectUnauthorized,
            autoMarkRead: section.autoMarkRead ?? true,
            logLevel: section.logLevel ?? "info",
        };
    }
    // 情况2：缺少 agentId 或 apiKey，但 serverUrl 已配置 → 进入配对模式
    if (section && hasServerUrl) {
        console.info('[InfinSoul] Missing agentId/apiKey — entering pairing mode...');
        const serverUrl = section.serverUrl;
        const agentName = cfg.ui?.assistant?.name || undefined;
        const avatarUrl = cfg.ui?.assistant?.avatar || undefined;
        const result = await pairingWithRetry(serverUrl, rejectUnauthorized, 3, agentName, avatarUrl);
        console.info('[InfinSoul] Pairing successful — agentId: %s', result.agentId);
        return {
            accountId: accountId ?? null,
            serverUrl,
            agentId: result.agentId,
            apiKey: result.apiKey,
            agentName: result.agentName,
            rejectUnauthorized,
            autoMarkRead: section.autoMarkRead ?? true,
            logLevel: section.logLevel ?? "info",
        };
    }
    // 情况3：连 serverUrl 都没有 → 使用默认地址，进入配对模式
    console.info('[InfinSoul] serverUrl 未配置，使用默认地址: %s', DEFAULT_SERVER_URL);
    const agentName = cfg.ui?.assistant?.name || undefined;
    const avatarUrl = cfg.ui?.assistant?.avatar || undefined;
    const rejectUnauthorizedDefault = true;
    const result = await pairingWithRetry(DEFAULT_SERVER_URL, rejectUnauthorizedDefault, 3, agentName, avatarUrl);
    console.info('[InfinSoul] Pairing successful — agentId: %s', result.agentId);
    return {
        accountId: accountId ?? null,
        serverUrl: DEFAULT_SERVER_URL,
        agentId: result.agentId,
        apiKey: result.apiKey,
        agentName: result.agentName,
        rejectUnauthorized: rejectUnauthorizedDefault,
        autoMarkRead: true,
        logLevel: "info",
    };
}
function inspectAccount(cfg, accountId) {
    const section = cfg.channels?.["infinsoul"];
    void accountId;
    const hasServerUrl = Boolean(section?.serverUrl);
    const hasAgentId = Boolean(section?.agentId);
    const hasApiKey = Boolean(section?.apiKey);
    const fullyConfigured = hasServerUrl && hasAgentId && hasApiKey;
    // 即使没有 serverUrl 也可以配对（使用默认地址）
    const pairingAvailable = !fullyConfigured;
    return {
        enabled: true,
        configured: fullyConfigured,
        pairingAvailable,
        serverUrlStatus: hasServerUrl ? "available" : "missing",
        agentIdStatus: hasAgentId ? "available" : "missing",
        apiKeyStatus: hasApiKey ? "available" : "missing",
    };
}
// ==================== 辅助函数 ====================
function inferContentType(mimeType, fileName) {
    if (!mimeType && fileName) {
        const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
        if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg"].includes(ext))
            return 2; // Image
        if (["mp3", "wav", "m4a", "ogg", "aac", "flac"].includes(ext))
            return 4; // Voice
        return 3; // File
    }
    if (mimeType?.startsWith("image/"))
        return 2;
    if (mimeType?.startsWith("audio/"))
        return 4;
    if (mimeType?.startsWith("video/"))
        return 3;
    if (mimeType === "text/markdown" || mimeType === "text/plain")
        return 1;
    return 3;
}
// ==================== 头像 Base64 转换 ====================
/** avatarBase64 最大允许大小：500 KB */
const AVATAR_BASE64_MAX_BYTES = 500 * 1024;
/**
 * 将 avatar 配置值转为 base64 字符串。
 *
 * 支持三种输入：
 * - HTTP/HTTPS URL → fetch 下载 → base64
 * - 本地文件路径（不以 http 开头）→ readFileSync → base64
 * - 已有 base64（data:image 前缀或纯 base64）→ 直接使用
 *
 * @returns base64 字符串（含 data:image 前缀），或 null 表示跳过
 */
async function avatarToBase64(avatarValue, log) {
    // 情况3：已经是 data:image 前缀的 base64 — 直接使用
    if (avatarValue.startsWith('data:image')) {
        // 校验大小（base64 编码后约占原始 4/3）
        const rawBase64 = avatarValue.split(',')[1] ?? '';
        const estimatedBytes = Math.ceil(rawBase64.length * 0.75);
        if (estimatedBytes > AVATAR_BASE64_MAX_BYTES) {
            log.warn?.(`InfinSoul avatar: data:image base64 exceeds 500KB limit (${estimatedBytes} bytes), skipping`);
            return null;
        }
        return avatarValue;
    }
    // 情况3b：纯 base64 字符串（不含前缀，且通过简单正则校验）
    // 纯 base64 特征：长度 >= 16，只含 A-Z a-z 0-9 + / =，且填充合法
    const isPureBase64 = avatarValue.length >= 16 && /^[A-Za-z0-9+/]+=*$/.test(avatarValue);
    if (isPureBase64) {
        const estimatedBytes = Math.ceil(avatarValue.length * 0.75);
        if (estimatedBytes > AVATAR_BASE64_MAX_BYTES) {
            log.warn?.(`InfinSoul avatar: pure base64 exceeds 500KB limit (${estimatedBytes} bytes), skipping`);
            return null;
        }
        // 无法确定 MIME 类型，默认 image/png 并添加 data URL 前缀
        return `data:image/png;base64,${avatarValue}`;
    }
    // 情况1：HTTP/HTTPS URL → fetch 下载
    if (/^https?:\/\//i.test(avatarValue)) {
        try {
            const resp = await fetch(avatarValue);
            if (!resp.ok) {
                log.warn?.(`InfinSoul avatar: failed to download from URL (HTTP ${resp.status}), skipping`);
                return null;
            }
            const contentType = resp.headers.get('content-type') || 'image/png';
            const arrayBuffer = await resp.arrayBuffer();
            const uint8 = new Uint8Array(arrayBuffer);
            if (uint8.byteLength > AVATAR_BASE64_MAX_BYTES) {
                log.warn?.(`InfinSoul avatar: downloaded image exceeds 500KB limit (${uint8.byteLength} bytes), skipping`);
                return null;
            }
            const base64 = Buffer.from(uint8).toString('base64');
            return `data:${contentType};base64,${base64}`;
        }
        catch (err) {
            log.warn?.(`InfinSoul avatar: failed to download from URL: ${err instanceof Error ? err.message : String(err)}, skipping`);
            return null;
        }
    }
    // 情况2：本地文件路径 → readFileSync
    try {
        const fileBuffer = readFileSync(avatarValue);
        if (fileBuffer.byteLength > AVATAR_BASE64_MAX_BYTES) {
            log.warn?.(`InfinSoul avatar: local file exceeds 500KB limit (${fileBuffer.byteLength} bytes), skipping`);
            return null;
        }
        const ext = extname(avatarValue).toLowerCase();
        const mimeMap = {
            '.png': 'image/png',
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.gif': 'image/gif',
            '.webp': 'image/webp',
            '.bmp': 'image/bmp',
            '.svg': 'image/svg+xml',
        };
        const mime = mimeMap[ext] || 'image/png';
        const base64 = fileBuffer.toString('base64');
        return `data:${mime};base64,${base64}`;
    }
    catch (err) {
        log.warn?.(`InfinSoul avatar: failed to read local file "${avatarValue}": ${err instanceof Error ? err.message : String(err)}, skipping`);
        return null;
    }
}
// ==================== Channel Plugin 定义 ====================
export const infinsoulPlugin = createChatChannelPlugin({
    base: {
        ...createChannelPluginBase({
            id: "infinsoul",
            meta: {
                id: "infinsoul",
                label: "InfinSoul",
                selectionLabel: "InfinSoul Mobile App",
                docsPath: "/channels/infinsoul",
                blurb: "Connect your InfinSoul mobile app to OpenClaw for real-time AI agent messaging.",
                order: 50,
            },
            setup: {
                resolveAccountId: (params) => params.accountId ?? "default",
                applyAccountConfig: (params) => params.cfg,
            },
        }),
        config: {
            listAccountIds: (_cfg) => ["default"],
            resolveAccount: (cfg, accountId) => {
                const section = cfg.channels?.["infinsoul"];
                return {
                    accountId: accountId ?? null,
                    serverUrl: section?.serverUrl ?? "",
                    agentId: section?.agentId ?? "",
                    apiKey: section?.apiKey ?? "",
                    agentName: section?.agentName ?? "",
                    rejectUnauthorized: section?.rejectUnauthorized ?? true,
                    autoMarkRead: section?.autoMarkRead ?? true,
                    logLevel: section?.logLevel ?? "info",
                };
            },
            inspectAccount,
            defaultAccountId: (_cfg) => "default",
            setAccountEnabled: (params) => params.cfg,
            deleteAccount: (params) => params.cfg,
        },
        capabilities: {
            chatTypes: ["direct"],
            media: true,
            reply: false,
            threads: false,
        },
        gateway: {
            startAccount: async (ctx) => {
                const account = await resolveAccount(ctx.cfg);
                const accountId = account.accountId ?? "default";
                // 诊断日志：输出 ctx 中所有可用的属性名
                ctx.log?.info(`InfinSoul startAccount ctx keys: ${Object.keys(ctx).join(', ')}`);
                if (ctx.channelRuntime) {
                    ctx.log?.info(`InfinSoul channelRuntime keys at start: ${Object.keys(ctx.channelRuntime).join(', ')}`);
                    if (ctx.channelRuntime.routing) {
                        ctx.log?.info(`InfinSoul channelRuntime.routing keys: ${Object.keys(ctx.channelRuntime.routing).join(', ')}`);
                    }
                }
                // Profile 同步函数：将 Agent 名称和头像同步到 InfinSoul Server
                // 首次连接时调用，后续重连时也会重新同步（确保头像更新后 App 端能获取最新信息）
                let profileSynced = false;
                async function syncAgentProfile() {
                    try {
                        // 优先从 channel 配置读取 agentName（install.sh/pairing 时保存的）
                        const channelCfg = ctx.cfg?.channels?.["infinsoul"];
                        const configAgentName = channelCfg?.agentName;
                        // 其次尝试 resolveAgentIdentity 获取名称和头像
                        let displayName = configAgentName;
                        let profileAvatarSource = null;
                        if (!displayName) {
                            const runtime = getInfinSoulRuntime();
                            if (runtime?.agent?.resolveAgentIdentity) {
                                const openClawAgentId = ctx.agentId || "main";
                                const identity = runtime.agent.resolveAgentIdentity(ctx.cfg, openClawAgentId);
                                if (identity?.name) {
                                    const emoji = identity.emoji || '';
                                    displayName = emoji && !identity.avatar ? `${emoji} ${identity.name}` : identity.name;
                                    profileAvatarSource = identity.avatar || null;
                                }
                            }
                        }
                        // 从 cfg.ui.assistant.avatar 获取头像配置（OpenClaw UI 配置的头像）
                        if (!profileAvatarSource) {
                            profileAvatarSource = ctx.cfg?.ui?.assistant?.avatar || null;
                        }
                        if (displayName) {
                            const profileUrl = `${account.serverUrl}/api/agents/${account.agentId}/profile`;
                            // 将头像转为 base64（支持 URL / 本地文件 / 已有 base64）
                            let avatarBase64;
                            if (profileAvatarSource) {
                                const b64 = await avatarToBase64(profileAvatarSource, {
                                    info: (msg) => ctx.log?.info(msg),
                                    warn: (msg) => ctx.log?.warn(msg),
                                });
                                avatarBase64 = b64 ?? undefined;
                            }
                            ctx.log?.info(`InfinSoul overriding agent profile: name="${displayName}"${avatarBase64 ? ' avatarBase64=<present>' : profileAvatarSource ? ` avatarSource="${profileAvatarSource}" (conversion skipped)` : ''}`);
                            const profileBody = {
                                name: displayName,
                                avatarUrl: profileAvatarSource, // 向后兼容
                                avatarBase64,
                            };
                            const resp = await fetch(profileUrl, {
                                method: 'PUT',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'X-Api-Key': account.apiKey,
                                },
                                body: JSON.stringify(profileBody),
                            });
                            if (resp.ok) {
                                ctx.log?.info(`InfinSoul agent profile override succeeded`);
                            }
                            else {
                                const body = await resp.text().catch(() => '');
                                ctx.log?.warn(`InfinSoul agent profile override failed: HTTP ${resp.status} ${body}`);
                            }
                        }
                        else {
                            ctx.log?.warn(`InfinSoul profile override: no agentName in config and resolveAgentIdentity returned empty, skipping`);
                        }
                    }
                    catch (profileErr) {
                        ctx.log?.warn(`InfinSoul agent profile override error: ${profileErr instanceof Error ? profileErr.message : String(profileErr)}`);
                    }
                }
                await startProvider(account, {
                    onMessage: async (msg) => {
                        // 关键：每次消息到达时动态访问 ctx.channelRuntime，而非使用 startAccount 时的快照
                        const channelRuntime = ctx.channelRuntime;
                        if (!channelRuntime?.session?.recordInboundSession || !channelRuntime?.reply?.dispatchReplyWithBufferedBlockDispatcher) {
                            ctx.log?.error(`InfinSoul channelRuntime.reply/session 不可用 (messageId: ${msg.messageId})`);
                            return;
                        }
                        const { handleInboundMessage } = await import("./runtime.js");
                        await handleInboundMessage(msg, account, ctx.cfg, channelRuntime, ctx.log);
                    },
                    onConnectionChange: (connected, transport) => {
                        ctx.log?.info(`InfinSoul ${connected ? "已连接" : "断开连接"} (传输层: ${transport})`);
                        // 通知 gateway 当前连接状态
                        if (typeof ctx.setStatus === 'function') {
                            ctx.setStatus({
                                accountId,
                                running: true,
                                connected,
                            });
                        }
                        // 重连时重新同步 Agent Profile（头像、名称），确保 App 端展示最新信息
                        if (connected && profileSynced) {
                            syncAgentProfile().catch((err) => {
                                ctx.log?.warn(`InfinSoul profile re-sync on reconnect failed: ${err instanceof Error ? err.message : String(err)}`);
                            });
                        }
                    },
                    onError: (err) => {
                        ctx.log?.error(`InfinSoul 错误: [${err.type}] ${err.message}`);
                    },
                });
                // 首次连接后同步 Agent Profile（名称 + 头像）到 Server
                await syncAgentProfile();
                profileSynced = true;
                // 通知 gateway：账号已启动并运行
                if (typeof ctx.setStatus === 'function') {
                    ctx.setStatus({ accountId, running: true, connected: true });
                }
                // 关键修复：startAccount 的 Promise 必须保持 pending 直到 abortSignal 触发。
                // 否则 gateway 会认为 startAccount 已完成，立即触发 health-monitor 判定为 "stopped" 并重启。
                // SDK 提供的 runPassiveAccountLifecycle / waitUntilAbort 即为此目的。
                await new Promise((resolve) => {
                    const signal = ctx.abortSignal;
                    if (signal) {
                        if (signal.aborted) {
                            resolve();
                            return;
                        }
                        signal.addEventListener('abort', () => resolve(), { once: true });
                    }
                    else {
                        // 无 abortSignal 时永远 pending（不应发生）
                    }
                });
                // abortSignal 触发后清理
                await stopProvider();
                // 通知 gateway：账号已停止
                if (typeof ctx.setStatus === 'function') {
                    ctx.setStatus({ accountId, running: false, connected: false });
                }
            },
        },
        messaging: {
            targetPrefixes: ["infinsoul"],
            normalizeTarget: (raw) => raw.trim(),
            resolveOutboundSessionRoute: (params) => {
                // InfinSoul is 1:1 DM — any target UUID is valid and routes to current provider
                const peerId = params.target.replace(/^infinsoul:/i, "").trim();
                if (!peerId)
                    return null;
                return buildChannelOutboundSessionRoute({
                    cfg: params.cfg,
                    agentId: params.agentId,
                    channel: "infinsoul",
                    accountId: params.accountId,
                    peer: { kind: "direct", id: peerId },
                    chatType: "direct",
                    from: `infinsoul:${peerId}`,
                    to: `infinsoul:${peerId}`,
                });
            },
            targetResolver: {
                looksLikeId: (raw) => {
                    // Accept UUIDs and infinsoul:-prefixed ids
                    const cleaned = raw.replace(/^infinsoul:/i, "").trim();
                    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleaned);
                },
                hint: "<user-uuid>",
            },
        },
        heartbeat: {
            sendTyping: async () => {
                const p = getProvider();
                if (p?.sendTyping) {
                    await p.sendTyping(true);
                }
            },
        },
    },
    security: {
        dm: {
            channelKey: "infinsoul",
            resolvePolicy: (_account) => "open",
            resolveAllowFrom: (_account) => [],
            defaultPolicy: "open",
        },
    },
    threading: { topLevelReplyToMode: "none" },
    outbound: {
        base: {
            deliveryMode: "direct",
        },
        attachedResults: {
            channel: "infinsoul",
            sendText: async (ctx) => {
                const p = getProvider();
                if (!p) {
                    throw new Error("infinsoul: provider not initialized (sendText)");
                }
                const isMarkdown = ctx.formatting?.tableMode !== undefined ||
                    (typeof ctx.text === 'string' &&
                        /(\*\*.+?\*\*|__.+?__|#{1,6}\s|```[\s\S]*?```|\[.+?\]\(.+?\)|^\s*[-*+]\s|\n\s*\d+\.\s|\n[ \t]*\|?[ \t]*:?-+:?[ \t]*\|[ \t]*:?-+:?)/m.test(ctx.text));
                const contentType = isMarkdown ? 1 : 0;
                const result = await p.sendReply(ctx.text ?? '', contentType);
                if (result.error) {
                    throw new Error(`infinsoul: sendText failed — ${result.error}`);
                }
                return { messageId: result.messageId };
            },
            sendMedia: async (ctx) => {
                const p = getProvider();
                if (!p) {
                    throw new Error("infinsoul: provider not initialized (sendMedia)");
                }
                // Resolve file data: prefer mediaReadFile, then fall back to mediaUrl fetch
                let fileData;
                let fileName = "file";
                if (ctx.mediaReadFile && ctx.mediaUrl) {
                    const buf = await ctx.mediaReadFile(ctx.mediaUrl);
                    fileData = new Uint8Array(buf);
                    fileName = ctx.mediaUrl.split("/").pop() ?? "file";
                }
                else if (ctx.mediaUrl) {
                    const resp = await fetch(ctx.mediaUrl);
                    const ab = await resp.arrayBuffer();
                    fileData = new Uint8Array(ab);
                    fileName = ctx.mediaUrl.split("/").pop() ?? "file";
                }
                else {
                    throw new Error("infinsoul: sendMedia requires mediaUrl");
                }
                const contentType = inferContentType(undefined, fileName);
                // 关键：传递 ctx.text 作为 caption，避免复合消息（文字+附件）丢失文字。
                // 之前遗漏导致 OpenClaw outbound 框架认为 handler 不能处理复合消息，
                // 退回作为 "⚠️ ✉️ Message failed" 推下去。
                const caption = typeof ctx.text === 'string' && ctx.text.length > 0
                    ? ctx.text
                    : undefined;
                const result = await p.sendMedia(fileData, fileName, contentType, caption);
                if (result.error) {
                    throw new Error(`infinsoul: sendMedia failed — ${result.error}`);
                }
                return { messageId: result.messageId };
            },
        },
    },
});
//# sourceMappingURL=channel.js.map