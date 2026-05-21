/**
 * InfinSoul Channel Plugin — 运行时注册
 *
 * 包含：
 * - 运行时存储（setInfinSoulRuntime / getInfinSoulRuntime）
 * - registerInfinSoulRuntime：启动 Provider、绑定入站消息路由、注册生命周期清理
 * - handleInboundMessage：完全通过 channelRuntime 注入函数处理入站消息（v2.0.13+）
 * - Agent 状态通知：在 dispatchReply 前发送 processing_started，在 deliver 完成后发送 processing_completed
 */
import type { PluginRuntime } from "openclaw/plugin-sdk/runtime-store";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/channel-core";
import type { InfinSoulResolvedAccount } from "./channel.js";
import type { IncomingPayload } from "./internal/types.js";
declare const setInfinSoulRuntime: (next: PluginRuntime) => void, getInfinSoulRuntime: () => PluginRuntime;
export { setInfinSoulRuntime, getInfinSoulRuntime };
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
export declare function handleInboundMessage(msg: IncomingPayload, account: InfinSoulResolvedAccount, cfg: any, channelRuntime: any, logger?: {
    info: (m: string) => void;
    warn: (m: string) => void;
    error: (m: string) => void;
}): Promise<void>;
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
export declare function registerInfinSoulRuntime(api: OpenClawPluginApi): void;
