/**
 * InfinSoul Channel Plugin — ITransport 传输层抽象接口
 */
import type { SendPayload, SendResult, IncomingPayload, EditPayload, RecallPayload, HistoryResult, MediaUploadResult, TransportError, ContentType } from '../types.js';
export interface ITransport {
    connect(): Promise<void>;
    disconnect(): Promise<void>;
    readonly isConnected: boolean;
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
}
