/**
 * InfinSoul Channel Plugin — SignalR 传输层实现
 *
 * 职责：封装与 InfinSoul 服务端 SignalR Hub 的所有通信，
 *       包括连接管理、消息串行化发送、事件监听、HTTP 辅助调用。
 */
import * as signalR from '@microsoft/signalr';
import type { InfinSoulConfig } from '../config.js';
import type { SendPayload, SendResult, IncomingPayload, EditPayload, RecallPayload, HistoryResult, MediaUploadResult, TransportError, ContentType } from '../types.js';
import type { ITransport } from './interface.js';
/**
 * SignalR 主传输通道实现
 *
 * 内部采用串行化发送队列，保证 Agent 单连接场景下消息严格有序。
 */
export declare class SignalRTransport implements ITransport {
    private readonly config;
    private readonly _deps?;
    private connection;
    private _isConnected;
    private sendQueue;
    private pendingResolve;
    private receiveHandlers;
    private editedHandlers;
    private recalledHandlers;
    private userTypingHandlers;
    private connectedHandlers;
    private disconnectedHandlers;
    private errorHandlers;
    private disconnectedNotified;
    constructor(config: InfinSoulConfig, // rejectUnauthorized kept for interface compat — TLS verification handled natively by Node.js — Let's Encrypt cert is valid
    _deps?: {
        connectionBuilder?: (url: string) => signalR.HubConnection;
    } | undefined);
    get isConnected(): boolean;
    connect(): Promise<void>;
    disconnect(): Promise<void>;
    private enqueue;
    sendMessage(payload: SendPayload): Promise<SendResult>;
    sendTyping(isTyping: boolean): Promise<void>;
    markDelivered(messageId: string): Promise<void>;
    markRead(messageId: string): Promise<void>;
    markChatRead(agentId: string): Promise<void>;
    editMessage(messageId: string, content: string, contentType: ContentType): Promise<void>;
    recallMessage(messageId: string): Promise<void>;
    getHistory(limit: number, before?: string): Promise<HistoryResult>;
    getMessagesSince(agentId: string, lastMessageId: string, limit?: number): Promise<IncomingPayload[]>;
    uploadMedia(file: Uint8Array, fileName: string): Promise<MediaUploadResult>;
    onReceiveMessage(handler: (msg: IncomingPayload) => void): void;
    onMessageEdited(handler: (edit: EditPayload) => void): void;
    onMessageRecalled(handler: (recall: RecallPayload) => void): void;
    onUserTyping(handler: (isTyping: boolean) => void): void;
    onConnected(handler: () => void): void;
    onDisconnected(handler: (reason: string) => void): void;
    onError(handler: (err: TransportError) => void): void;
    private registerEventHandlers;
    private cleanupConnection;
    private notifyError;
    private mapMessageResponse;
}
