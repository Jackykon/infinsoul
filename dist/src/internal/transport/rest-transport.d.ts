/**
 * InfinSoul Channel Plugin — REST 降级传输层
 *
 * 职责：当 SignalR 不可用时，通过 REST API 轮询实现消息收发。
 */
import type { InfinSoulConfig } from '../config.js';
import type { ITransport } from './interface.js';
import type { SendPayload, SendResult, IncomingPayload, EditPayload, RecallPayload, HistoryResult, MediaUploadResult, TransportError, ContentType } from '../types.js';
export declare class RestTransport implements ITransport {
    private readonly config;
    private _isConnected;
    private pollTimer;
    private heartbeatTimer;
    private receiveHandlers;
    private editedHandlers;
    private recalledHandlers;
    private userTypingHandlers;
    private connectedHandlers;
    private disconnectedHandlers;
    private errorHandlers;
    constructor(config: InfinSoulConfig);
    get isConnected(): boolean;
    connect(): Promise<void>;
    disconnect(): Promise<void>;
    sendMessage(payload: SendPayload): Promise<SendResult>;
    sendTyping(): Promise<void>;
    markDelivered(): Promise<void>;
    markRead(messageId: string): Promise<void>;
    markChatRead(): Promise<void>;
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
    private _startPollTimer;
    private _startHeartbeatTimer;
    private _stopTimers;
    private _mapMessageResponse;
    private _notifyError;
    private request;
}
