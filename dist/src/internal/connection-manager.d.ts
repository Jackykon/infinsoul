/**
 * InfinSoul Channel Plugin — 连接管理器
 *
 * 职责：协调 SignalRTransport 与 RestTransport，实现自动重连、降级切换、自动回切。
 */
import type { InfinSoulConfig } from './config.js';
import type { ITransport } from './transport/interface.js';
import type { SendPayload, SendResult, IncomingPayload, EditPayload, RecallPayload, HistoryResult, MediaUploadResult, TransportError, ContentType } from './types.js';
export declare class ConnectionManager implements ITransport {
    private readonly config;
    private readonly _deps?;
    private _activeTransport;
    private signalrTransport;
    private restTransport;
    private reconnecting;
    private manuallyDisconnecting;
    private signalrRecoveryTimer;
    private degradedSince;
    private degradedWarningIssued;
    private receiveHandlers;
    private editedHandlers;
    private recalledHandlers;
    private userTypingHandlers;
    private connectedHandlers;
    private disconnectedHandlers;
    private errorHandlers;
    private transportChangeHandlers;
    private catchingUp;
    private bufferedMessages;
    constructor(config: InfinSoulConfig, _deps?: {
        createSignalR?: (config: InfinSoulConfig) => ITransport;
        createRest?: (config: InfinSoulConfig) => ITransport;
        recoveryIntervalMs?: number;
    } | undefined);
    get activeTransport(): 'signalr' | 'rest' | 'none';
    get isConnected(): boolean;
    connect(): Promise<void>;
    disconnect(): Promise<void>;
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
    onTransportChange(handler: (transport: 'signalr' | 'rest') => void): void;
    startCatchUp(): void;
    flushBufferedMessages(): void;
    private get currentTransport();
    private handleDisconnect;
    private startSignalRRecovery;
    private stopSignalRRecovery;
    private rebindEvents;
    private dispatchMessage;
    private log;
}
