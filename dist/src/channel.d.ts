/**
 * InfinSoul Channel Plugin — 核心实现
 *
 * 单层 OpenClaw Extension 架构：所有 Provider 逻辑内联在 src/internal/ 中，
 * 不依赖外部 @infinsoul/channel 包。
 */
import { InfinSoulChannelProvider } from "./internal/provider.js";
import type { IncomingPayload } from "./internal/types.js";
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
export declare function getProvider(): InfinSoulChannelProvider | null;
export declare function startProvider(account: InfinSoulResolvedAccount, callbacks: {
    onMessage: (msg: IncomingPayload) => void | Promise<void>;
    onConnectionChange: (connected: boolean, transport: string) => void;
    onError: (err: {
        type: string;
        message: string;
    }) => void;
}): Promise<void>;
export declare function stopProvider(): Promise<void>;
export declare const infinsoulPlugin: import("openclaw/plugin-sdk/channel-core").ChannelPlugin<InfinSoulResolvedAccount, unknown, unknown>;
