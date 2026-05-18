/**
 * InfinSoul Channel Plugin — 核心实现
 *
 * 单层 OpenClaw Extension 架构：所有 Provider 逻辑内联在 src/internal/ 中，
 * 不依赖外部 @infinsoul/channel 包。
 */

import {
  createChatChannelPlugin,
  createChannelPluginBase,
  buildChannelOutboundSessionRoute,
} from "openclaw/plugin-sdk/channel-core";
import type { OpenClawConfig } from "openclaw/plugin-sdk/channel-core";
import type { ChannelOutboundContext } from "openclaw/plugin-sdk/channel-contract";
import { InfinSoulChannelProvider } from "./internal/provider.js";
import { pairingWithRetry, PairingError } from "./internal/pairing.js";
import { getInfinSoulRuntime } from "./runtime.js";
import { mirrorToMainSession } from "./internal/mirror-session.js";
import type {
  IncomingPayload,
  SendResult,
  ContentType,
} from "./internal/types.js";

const DEFAULT_SERVER_URL = "http://192.168.1.100";

// ==================== 类型定义 ====================

export type InfinSoulResolvedAccount = {
  accountId: string | null;
  serverUrl: string;
  agentId: string;
  apiKey: string;
  agentName: string;
  rejectUnauthorized: boolean;
  autoMarkRead: boolean;
  logLevel: string;
  crossSessionMirror: boolean;
  mirrorMessagePrefix: string;
};

// ==================== 运行时 Provider 存储 ====================

let provider: InfinSoulChannelProvider | null = null;

/**
 * 模块级 channelRuntime 引用，由 startAccount 写入、abortSignal 后清理。
 *
 * 用途：outbound（如 message tool）链路下发消息时，需要 mirrorToMainSession
 * 解析 sessions.json 路径，因此必须在出站时拿到 channelRuntime。
 * 注：runtime.ts 的入站 dispatch 会自带 channelRuntime 参数，不依赖这里。
 */
let channelRuntimeRef: any = null;

export function getProvider(): InfinSoulChannelProvider | null {
  return provider;
}

export async function startProvider(
  account: InfinSoulResolvedAccount,
  callbacks: {
    onMessage: (msg: IncomingPayload) => void | Promise<void>;
    onConnectionChange: (connected: boolean, transport: string) => void;
    onError: (err: { type: string; message: string }) => void;
  },
): Promise<void> {
  if (provider) {
    await provider.stop();
  }

  provider = new InfinSoulChannelProvider(
    {
      serverUrl: account.serverUrl,
      agentId: account.agentId,
      apiKey: account.apiKey,
      rejectUnauthorized: account.rejectUnauthorized,
      autoMarkRead: account.autoMarkRead,
      logLevel: account.logLevel as 'debug' | 'info' | 'warn' | 'error',
    },
    callbacks,
  );

  await provider.start();
}

export async function stopProvider(): Promise<void> {
  if (provider) {
    await provider.stop();
    provider = null;
  }
}

// ==================== 账号解析 ====================

async function resolveAccount(
  cfg: OpenClawConfig,
  accountId?: string | null,
): Promise<InfinSoulResolvedAccount> {
  const section = (cfg.channels as Record<string, unknown> | undefined)?.["infinsoul"] as Record<string, unknown> | undefined;

  const hasServerUrl = Boolean(section?.serverUrl);
  const hasAgentId = Boolean(section?.agentId);
  const hasApiKey = Boolean(section?.apiKey);
  const rejectUnauthorized = (section?.rejectUnauthorized as boolean | undefined) ?? true;

  // 情况1：三个必填项齐全 → 走现有逻辑（向后兼容）
  if (section && hasServerUrl && hasAgentId && hasApiKey) {
    return {
      accountId: accountId ?? null,
      serverUrl: section.serverUrl as string,
      agentId: section.agentId as string,
      apiKey: section.apiKey as string,
      agentName: (section.agentName as string | undefined) ?? "",
      rejectUnauthorized,
      autoMarkRead: (section.autoMarkRead as boolean | undefined) ?? true,
      logLevel: (section.logLevel as string | undefined) ?? "info",
      crossSessionMirror: (section.crossSessionMirror as boolean | undefined) ?? true,
      mirrorMessagePrefix: (section.mirrorMessagePrefix as string | undefined) ?? "[InfinSoul]",
    };
  }

  // 情况2：缺少 agentId 或 apiKey，但 serverUrl 已配置 → 进入配对模式
  if (section && hasServerUrl) {
    console.info('[InfinSoul] Missing agentId/apiKey — entering pairing mode...');

    const serverUrl = section.serverUrl as string;
    const agentName = (cfg.ui?.assistant?.name as string | undefined) || undefined;
    const avatarUrl = (cfg.ui?.assistant?.avatar as string | undefined) || undefined;
    const result = await pairingWithRetry(serverUrl, rejectUnauthorized, 3, agentName, avatarUrl);

    console.info('[InfinSoul] Pairing successful — agentId: %s', result.agentId);

    return {
      accountId: accountId ?? null,
      serverUrl,
      agentId: result.agentId,
      apiKey: result.apiKey,
      agentName: result.agentName,
      rejectUnauthorized,
      autoMarkRead: (section.autoMarkRead as boolean | undefined) ?? true,
      logLevel: (section.logLevel as string | undefined) ?? "info",
      crossSessionMirror: (section.crossSessionMirror as boolean | undefined) ?? true,
      mirrorMessagePrefix: (section.mirrorMessagePrefix as string | undefined) ?? "[InfinSoul]",
    };
  }

  // 情况3：连 serverUrl 都没有 → 使用默认地址，进入配对模式
  console.info('[InfinSoul] serverUrl 未配置，使用默认地址: %s', DEFAULT_SERVER_URL);
  const agentName = (cfg.ui?.assistant?.name as string | undefined) || undefined;
  const avatarUrl = (cfg.ui?.assistant?.avatar as string | undefined) || undefined;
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
    crossSessionMirror: true,
    mirrorMessagePrefix: "[InfinSoul]",
  };
}

function inspectAccount(cfg: OpenClawConfig, accountId?: string | null) {
  const section = (cfg.channels as Record<string, unknown> | undefined)?.["infinsoul"] as Record<string, unknown> | undefined;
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

function inferContentType(mimeType?: string, fileName?: string): number {
  if (!mimeType && fileName) {
    const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
    if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "svg"].includes(ext)) return 2; // Image
    if (["mp3", "wav", "m4a", "ogg", "aac", "flac"].includes(ext)) return 4; // Voice
    return 3; // File
  }

  if (mimeType?.startsWith("image/")) return 2;
  if (mimeType?.startsWith("audio/")) return 4;
  if (mimeType?.startsWith("video/")) return 3;
  if (mimeType === "text/markdown" || mimeType === "text/plain") return 1;
  return 3;
}

// ==================== Channel Plugin 定义 ====================

export const infinsoulPlugin = createChatChannelPlugin<InfinSoulResolvedAccount>({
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
        resolveAccountId: (params: { cfg: OpenClawConfig; accountId?: string }) =>
          params.accountId ?? "default",
        applyAccountConfig: (params: { cfg: OpenClawConfig; accountId: string; input: any }) =>
          params.cfg,
      },
    }),
    config: {
      listAccountIds: (_cfg: OpenClawConfig) => ["default"],
      resolveAccount: (cfg: OpenClawConfig, accountId?: string | null): InfinSoulResolvedAccount => {
        const section = (cfg.channels as Record<string, unknown> | undefined)?.["infinsoul"] as Record<string, unknown> | undefined;
        return {
          accountId: accountId ?? null,
          serverUrl: (section?.serverUrl as string) ?? "",
          agentId: (section?.agentId as string) ?? "",
          apiKey: (section?.apiKey as string) ?? "",
          agentName: (section?.agentName as string | undefined) ?? "",
          rejectUnauthorized: (section?.rejectUnauthorized as boolean | undefined) ?? true,
          autoMarkRead: (section?.autoMarkRead as boolean | undefined) ?? true,
          logLevel: (section?.logLevel as string | undefined) ?? "info",
          crossSessionMirror: (section?.crossSessionMirror as boolean | undefined) ?? true,
          mirrorMessagePrefix: (section?.mirrorMessagePrefix as string | undefined) ?? "[InfinSoul]",
        };
      },
      inspectAccount,
      defaultAccountId: (_cfg: OpenClawConfig) => "default",
      setAccountEnabled: (params: { cfg: OpenClawConfig; [key: string]: unknown }) => params.cfg,
      deleteAccount: (params: { cfg: OpenClawConfig; [key: string]: unknown }) => params.cfg,
    },
    capabilities: {
      chatTypes: ["direct"],
      media: true,
      reply: false,
      threads: false,
    },
    gateway: {
      startAccount: async (ctx: any) => {
        const account = await resolveAccount(ctx.cfg);
        const accountId = account.accountId ?? "default";

        // 保存 channelRuntime 引用，供 outbound（message tool）路径镜像 main session 使用
        channelRuntimeRef = ctx.channelRuntime ?? null;

        // 诊断日志：输出 ctx 中所有可用的属性名
        ctx.log?.info(`InfinSoul startAccount ctx keys: ${Object.keys(ctx).join(', ')}`);
        if (ctx.channelRuntime) {
          ctx.log?.info(`InfinSoul channelRuntime keys at start: ${Object.keys(ctx.channelRuntime).join(', ')}`);
          if (ctx.channelRuntime.routing) {
            ctx.log?.info(`InfinSoul channelRuntime.routing keys: ${Object.keys(ctx.channelRuntime.routing).join(', ')}`);
          }
        }

        await startProvider(account, {
          onMessage: async (msg: IncomingPayload) => {
            // 关键：每次消息到达时动态访问 ctx.channelRuntime，而非使用 startAccount 时的快照
            const channelRuntime = ctx.channelRuntime;

            if (!channelRuntime?.session?.recordInboundSession || !channelRuntime?.reply?.dispatchReplyWithBufferedBlockDispatcher) {
              ctx.log?.error(`InfinSoul channelRuntime.reply/session 不可用 (messageId: ${msg.messageId})`);
              return;
            }

            const { handleInboundMessage } = await import("./runtime.js");
            await handleInboundMessage(msg, account, ctx.cfg, channelRuntime, ctx.log);
          },
          onConnectionChange: (connected: boolean, transport: string) => {
            ctx.log?.info(`InfinSoul ${connected ? "已连接" : "断开连接"} (传输层: ${transport})`);
            // 通知 gateway 当前连接状态
            if (typeof ctx.setStatus === 'function') {
              ctx.setStatus({
                accountId,
                running: true,
                connected,
              });
            }
          },
          onError: (err: { type: string; message: string }) => {
            ctx.log?.error(`InfinSoul 错误: [${err.type}] ${err.message}`);
          },
        });

        // 覆盖 Gateway 自动注册的代理名称和图标
        // Gateway 使用模型名称（如 "DeepSeek Chat"）而非 Agent 身份名称
        try {
          // 优先从 channel 配置读取 agentName（install.sh/pairing 时保存的）
          const channelCfg = (ctx.cfg?.channels as Record<string, unknown> | undefined)?.["infinsoul"] as Record<string, unknown> | undefined;
          const configAgentName = channelCfg?.agentName as string | undefined;

          // 其次尝试 resolveAgentIdentity
          let displayName: string | undefined = configAgentName;
          let profileAvatarUrl: string | null = null;

          if (!displayName) {
            const runtime = getInfinSoulRuntime();
            if (runtime?.agent?.resolveAgentIdentity) {
              const openClawAgentId = (ctx.agentId as string | undefined) || "main";
              const identity = runtime.agent.resolveAgentIdentity(ctx.cfg, openClawAgentId);
              if (identity?.name) {
                const emoji = identity.emoji || '';
                displayName = emoji && !identity.avatar ? `${emoji} ${identity.name}` : identity.name;
                profileAvatarUrl = identity.avatar || null;
              }
            }
          }

          if (displayName) {
            const profileUrl = `${account.serverUrl}/api/agents/${account.agentId}/profile`;
            ctx.log?.info(`InfinSoul overriding agent profile: name="${displayName}"`);

            const resp = await fetch(profileUrl, {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/json',
                'X-Api-Key': account.apiKey,
              },
              body: JSON.stringify({
                name: displayName,
                avatarUrl: profileAvatarUrl,
              }),
            });

            if (resp.ok) {
              ctx.log?.info(`InfinSoul agent profile override succeeded`);
            } else {
              const body = await resp.text().catch(() => '');
              ctx.log?.warn(`InfinSoul agent profile override failed: HTTP ${resp.status} ${body}`);
            }
          } else {
            ctx.log?.warn(`InfinSoul profile override: no agentName in config and resolveAgentIdentity returned empty, skipping`);
          }
        } catch (profileErr) {
          ctx.log?.warn(`InfinSoul agent profile override error: ${profileErr instanceof Error ? profileErr.message : String(profileErr)}`);
        }

        // 通知 gateway：账号已启动并运行
        if (typeof ctx.setStatus === 'function') {
          ctx.setStatus({ accountId, running: true, connected: true });
        }

        // 关键修复：startAccount 的 Promise 必须保持 pending 直到 abortSignal 触发。
        // 否则 gateway 会认为 startAccount 已完成，立即触发 health-monitor 判定为 "stopped" 并重启。
        // SDK 提供的 runPassiveAccountLifecycle / waitUntilAbort 即为此目的。
        await new Promise<void>((resolve) => {
          const signal: AbortSignal | undefined = ctx.abortSignal;
          if (signal) {
            if (signal.aborted) {
              resolve();
              return;
            }
            signal.addEventListener('abort', () => resolve(), { once: true });
          } else {
            // 无 abortSignal 时永远 pending（不应发生）
          }
        });

        // abortSignal 触发后清理
        await stopProvider();
        channelRuntimeRef = null;

        // 通知 gateway：账号已停止
        if (typeof ctx.setStatus === 'function') {
          ctx.setStatus({ accountId, running: false, connected: false });
        }
      },
    },
    messaging: {
      targetPrefixes: ["infinsoul"],
      normalizeTarget: (raw: string) => raw.trim(),
      resolveOutboundSessionRoute: (params: {
        cfg: OpenClawConfig;
        agentId: string;
        accountId?: string | null;
        target: string;
      }) => {
        // InfinSoul is 1:1 DM — any target UUID is valid and routes to current provider
        const peerId = params.target.replace(/^infinsoul:/i, "").trim();
        if (!peerId) return null;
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
        looksLikeId: (raw: string) => {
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
      resolvePolicy: (_account: InfinSoulResolvedAccount) => "open" as const,
      resolveAllowFrom: (_account: InfinSoulResolvedAccount) => [] as string[],
      defaultPolicy: "open",
    },
  },

  threading: { topLevelReplyToMode: "none" as const },

  outbound: {
    base: {
      deliveryMode: "direct" as const,
    },
    attachedResults: {
      channel: "infinsoul",
      sendText: async (ctx: ChannelOutboundContext) => {
        const p = getProvider();
        if (!p) {
          throw new Error("infinsoul: provider not initialized (sendText)");
        }

        const isMarkdown =
          ctx.formatting?.tableMode !== undefined ||
          (typeof ctx.text === 'string' &&
            /(\*\*.+?\*\*|__.+?__|#{1,6}\s|```[\s\S]*?```|\[.+?\]\(.+?\)|^\s*[-*+]\s|\n\s*\d+\.\s|\n[ \t]*\|?[ \t]*:?-+:?[ \t]*\|[ \t]*:?-+:?)/m.test(ctx.text));

        const contentType: ContentType = isMarkdown ? 1 : 0;
        const result: SendResult = await p.sendReply(ctx.text ?? '', contentType);

        if (result.error) {
          throw new Error(`infinsoul: sendText failed — ${result.error}`);
        }

        // 跨渠道镜像：message tool / outbound 路径也需要回写 main session JSONL，
        // 否则 Web UI 看不到由 agent 主动推送的消息（仅 App 端可见）。
        await mirrorOutboundReply(ctx, {
          text: ctx.text ?? '',
          mediaUrl: undefined,
          messageId: result.messageId ?? `outbound-text-${Date.now()}`,
          kind: 'text',
        });

        return { messageId: result.messageId };
      },
      sendMedia: async (ctx: ChannelOutboundContext) => {
        const p = getProvider();
        if (!p) {
          throw new Error("infinsoul: provider not initialized (sendMedia)");
        }

        // Resolve file data: prefer mediaReadFile, then fall back to mediaUrl fetch
        let fileData: Uint8Array;
        let fileName = "file";

        if (ctx.mediaReadFile && ctx.mediaUrl) {
          const buf = await ctx.mediaReadFile(ctx.mediaUrl);
          fileData = new Uint8Array(buf);
          fileName = ctx.mediaUrl.split("/").pop() ?? "file";
        } else if (ctx.mediaUrl) {
          const resp = await fetch(ctx.mediaUrl);
          const ab = await resp.arrayBuffer();
          fileData = new Uint8Array(ab);
          fileName = ctx.mediaUrl.split("/").pop() ?? "file";
        } else {
          throw new Error("infinsoul: sendMedia requires mediaUrl");
        }

        const contentType = inferContentType(undefined, fileName);

        // 关键：传递 ctx.text 作为 caption，避免复合消息（文字+附件）丢失文字。
        // 之前遗漏导致 OpenClaw outbound 框架认为 handler 不能处理复合消息，
        // 退回作为 "⚠️ ✉️ Message failed" 推下去。
        const caption = typeof ctx.text === 'string' && ctx.text.length > 0
          ? ctx.text
          : undefined;

        const result: SendResult = await p.sendMedia(
          fileData,
          fileName,
          contentType as ContentType,
          caption,
        );

        if (result.error) {
          throw new Error(`infinsoul: sendMedia failed — ${result.error}`);
        }

        // 跨渠道镜像：message tool / outbound 路径也需要回写 main session JSONL
        await mirrorOutboundReply(ctx, {
          text: typeof ctx.text === 'string' ? ctx.text : '',
          mediaUrl: ctx.mediaUrl,
          messageId: result.messageId ?? `outbound-media-${Date.now()}`,
          kind: 'media',
        });

        return { messageId: result.messageId };
      },
    },
  },
});

// ==================== Outbound 镜像辅助函数 ====================

/**
 * 将 outbound（message tool）路径的 agent 回复镜像到 OpenClaw main session。
 *
 * 设计原则：
 * - 静默失败：mirrorToMainSession 内部已 try-catch，外层再加 .catch 保险
 * - 受 channels.infinsoul.crossSessionMirror 配置控制（默认 true）
 * - 仅写 assistant 角色（outbound 路径没有用户原始消息要镜像）
 */
async function mirrorOutboundReply(
  ctx: ChannelOutboundContext,
  payload: {
    text: string;
    mediaUrl: string | undefined;
    messageId: string;
    kind: 'text' | 'media';
  },
): Promise<void> {
  if (!channelRuntimeRef) return;

  const section = (ctx.cfg?.channels as Record<string, unknown> | undefined)?.["infinsoul"] as
    | Record<string, unknown>
    | undefined;
  const crossSessionMirror = (section?.crossSessionMirror as boolean | undefined) ?? true;
  if (!crossSessionMirror) return;

  // 无文本也无媒体则没什么可镜像的
  if (!payload.text && !payload.mediaUrl) return;

  try {
    await mirrorToMainSession({
      role: 'assistant',
      messageId: payload.messageId,
      text: payload.text,
      mediaUrl: payload.mediaUrl,
      timestamp: Date.now(),
      channelRuntime: channelRuntimeRef,
    });
  } catch {
    // mirrorToMainSession 自身已有完整 try-catch + warn 日志，这里再保一层
  }
}
