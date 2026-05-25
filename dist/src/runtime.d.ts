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
export declare function registerInfinSoulRuntime(api: OpenClawPluginApi): void;
