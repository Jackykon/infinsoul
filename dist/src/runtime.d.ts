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
 * 供 OpenClaw 在插件注册时调用，仅做日志输出。
 * Provider 的实际启动和停止现在由 gateway.startAccount 管理。
 */
export declare function registerInfinSoulRuntime(api: OpenClawPluginApi): void;
