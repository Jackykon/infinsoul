/**
 * InfinSoul Channel Plugin — InfinSoulChannelProvider 主类
 *
 * 职责：整合 ConnectionManager（传输层）和 MessageStateMachine（去重），
 *       实现完整的消息处理业务逻辑。
 */
import type { InfinSoulConfig, InfinSoulRequiredConfig } from './config.js';
import type { SendResult, IncomingPayload, EditPayload, RecallPayload, HistoryResult, TransportError, ContentType } from './types.js';
export interface ProviderEventHandlers {
    onMessage?: (msg: IncomingPayload) => void | Promise<void>;
    onMessageEdited?: (edit: EditPayload) => void;
    onMessageRecalled?: (recall: RecallPayload) => void;
    onUserTyping?: (isTyping: boolean) => void;
    onConnectionChange?: (connected: boolean, transport: 'signalr' | 'rest' | 'none') => void;
    onError?: (err: TransportError) => void;
}
export declare class InfinSoulChannelProvider {
    private readonly connectionManager;
    private readonly stateMachine;
    private readonly resolvedConfig;
    private readonly handlers;
    private typingTimer;
    private reconnectCount;
    private toolsWritten;
    constructor(config: InfinSoulRequiredConfig & Partial<InfinSoulConfig>, handlers?: ProviderEventHandlers);
    get isConnected(): boolean;
    get activeTransport(): 'signalr' | 'rest' | 'none';
    get config(): InfinSoulConfig;
    start(): Promise<void>;
    stop(): Promise<void>;
    sendTyping(isTyping: boolean): Promise<void>;
    sendReply(content: string, contentType?: ContentType): Promise<SendResult>;
    sendMedia(file: Uint8Array, fileName: string, contentType: ContentType, caption?: string): Promise<SendResult>;
    /**
     * 发送已上传媒体的引用消息（跳过上传步骤）。
     *
     * 适用场景：大文件（> 4 MB）由调用方通过 REST 直传上传后，
     * 仅需通过 SignalR/REST 发送轻量元数据消息（contentType + mediaUrl + mediaBytes + mediaMime），
     * 避免大消息体触发 SignalR 单条消息上限（~6 MB）。
     */
    sendMediaByReference(mediaUrl: string, mediaBytes: number, mediaMime: string, contentType: ContentType, caption?: string, mediaFileName?: string): Promise<SendResult>;
    editMessage(messageId: string, content: string, contentType?: ContentType): Promise<void>;
    recallMessage(messageId: string): Promise<void>;
    getHistory(limit?: number, before?: string): Promise<HistoryResult>;
    private handleIncomingMessage;
    private catchUpAfterReconnect;
    private resetTypingTimeout;
    private clearTypingTimeout;
    private log;
}
