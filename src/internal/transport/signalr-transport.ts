/**
 * InfinSoul Channel Plugin — SignalR 传输层实现
 *
 * 职责：封装与 InfinSoul 服务端 SignalR Hub 的所有通信，
 *       包括连接管理、消息串行化发送、事件监听、HTTP 辅助调用。
 */

import * as signalR from '@microsoft/signalr';
import type { InfinSoulConfig } from '../config.js';
import type {
  SendPayload,
  SendResult,
  IncomingPayload,
  EditPayload,
  RecallPayload,
  HistoryResult,
  MediaUploadResult,
  TransportError,
  ContentType,
  MessageResponse,
  MessagesPageResponse,
} from '../types.js';
import { inferMimeType } from '../types.js';
import type { ITransport } from './interface.js';
import { toTransportError } from '../errors.js';

/**
 * SignalR 主传输通道实现
 *
 * 内部采用串行化发送队列，保证 Agent 单连接场景下消息严格有序。
 */
export class SignalRTransport implements ITransport {
  private connection: signalR.HubConnection | null = null;
  private _isConnected = false;
  private sendQueue: Promise<void> = Promise.resolve();
  private pendingResolve: ((r: SendResult) => void) | null = null;

  private receiveHandlers: Array<(msg: IncomingPayload) => void> = [];
  private editedHandlers: Array<(edit: EditPayload) => void> = [];
  private recalledHandlers: Array<(recall: RecallPayload) => void> = [];
  private userTypingHandlers: Array<(isTyping: boolean) => void> = [];
  private connectedHandlers: Array<() => void> = [];
  private disconnectedHandlers: Array<(reason: string) => void> = [];
  private errorHandlers: Array<(err: TransportError) => void> = [];

  private disconnectedNotified = false;

  constructor(
    private readonly config: InfinSoulConfig, // rejectUnauthorized kept for interface compat — TLS verification handled natively by Node.js — Let's Encrypt cert is valid
    private readonly _deps?: {
      connectionBuilder?: (url: string) => signalR.HubConnection;
    },
  ) {}

  get isConnected(): boolean {
    return this._isConnected;
  }

  async connect(): Promise<void> {
    if (this.connection) {
      throw new Error('Connection already established');
    }

    const url = `${this.config.serverUrl}/hubs/chat?api_key=${this.config.apiKey}`;

    if (this._deps?.connectionBuilder) {
      this.connection = this._deps.connectionBuilder(url);
    } else {
      this.connection = new signalR.HubConnectionBuilder()
        .withUrl(url)
        .withAutomaticReconnect(this.config.reconnectDelays)
        .build();
      this.connection.serverTimeoutInMilliseconds = 45000;
      this.connection.keepAliveIntervalInMilliseconds = 15000;
    }

    this.connection.onreconnecting((error) => {
      this._isConnected = false;
      const reason = error ? error.message : 'reconnecting';
      if (!this.disconnectedNotified) {
        this.disconnectedNotified = true;
        this.disconnectedHandlers.forEach((h) => h(reason));
      }
    });

    this.connection.onreconnected(() => {
      this._isConnected = true;
      this.disconnectedNotified = false;
      this.connectedHandlers.forEach((h) => h());
    });

    this.connection.onclose((error) => {
      this._isConnected = false;
      const reason = error ? error.message : 'connection closed';
      if (!this.disconnectedNotified) {
        this.disconnectedNotified = true;
        this.disconnectedHandlers.forEach((h) => h(reason));
      }
    });

    this.registerEventHandlers();

    try {
      await this.connection.start();
      this._isConnected = true;
      this.disconnectedNotified = false;
      this.connectedHandlers.forEach((h) => h());
    } catch (err) {
      this.cleanupConnection();
      this.notifyError('connection', err);
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    this.cleanupConnection();
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const resultPromise = this.sendQueue.then(() => operation());
    this.sendQueue = resultPromise.then(() => undefined, () => undefined);
    return resultPromise;
  }

  sendMessage(payload: SendPayload): Promise<SendResult> {
    const operation = () =>
      new Promise<SendResult>((resolve) => {
        if (!this.connection || !this._isConnected) {
          resolve({
            messageId: '',
            timestamp: new Date().toISOString(),
            error: 'not connected',
          });
          return;
        }

        const timeoutId = setTimeout(() => {
          if (this.pendingResolve) {
            this.pendingResolve({
              messageId: '',
              timestamp: new Date().toISOString(),
              error: 'no echo received within timeout',
            });
          }
        }, 10_000);

        this.pendingResolve = (result: SendResult) => {
          clearTimeout(timeoutId);
          this.pendingResolve = null;
          resolve(result);
        };

        this.connection!
          .invoke(
            'SendMessageToUser',
            payload.content,
            payload.contentType,
            payload.mediaUrl ?? null,
            payload.mediaBytes ?? null,
            payload.mediaMime ?? null,
            payload.mediaFileName ?? null,
          )
          .catch((err: unknown) => {
            clearTimeout(timeoutId);
            this.pendingResolve = null;
            const msg = err instanceof Error ? err.message : String(err);
            this.notifyError('send', err);
            resolve({
              messageId: '',
              timestamp: new Date().toISOString(),
              error: msg,
            });
          });
      });

    return this.enqueue(operation);
  }

  async sendTyping(isTyping: boolean): Promise<void> {
    if (!this.connection) throw new Error('not connected');
    return this.enqueue(async () => {
      try {
        await this.connection!.invoke('SendTyping', isTyping);
      } catch (err) {
        this.notifyError('send', err);
        throw err;
      }
    });
  }

  async markDelivered(messageId: string): Promise<void> {
    if (!this.connection) throw new Error('not connected');
    return this.enqueue(async () => {
      try {
        await this.connection!.invoke('MarkDelivered', messageId);
      } catch (err) {
        this.notifyError('send', err);
        throw err;
      }
    });
  }

  async markRead(messageId: string): Promise<void> {
    if (!this.connection) throw new Error('not connected');
    return this.enqueue(async () => {
      try {
        await this.connection!.invoke('MarkMessageRead', messageId);
      } catch (err) {
        this.notifyError('send', err);
        throw err;
      }
    });
  }

  async markChatRead(agentId: string): Promise<void> {
    if (!this.connection) throw new Error('not connected');
    return this.enqueue(async () => {
      try {
        await this.connection!.invoke('MarkChatAsRead', agentId);
      } catch (err) {
        this.notifyError('send', err);
        throw err;
      }
    });
  }

  async editMessage(messageId: string, content: string, contentType: ContentType): Promise<void> {
    if (!this.connection) throw new Error('not connected');
    return this.enqueue(async () => {
      try {
        await this.connection!.invoke('EditMessage', messageId, content, contentType);
      } catch (err) {
        this.notifyError('send', err);
        throw err;
      }
    });
  }

  async recallMessage(messageId: string): Promise<void> {
    if (!this.connection) throw new Error('not connected');
    return this.enqueue(async () => {
      try {
        await this.connection!.invoke('RecallMessage', messageId);
      } catch (err) {
        this.notifyError('send', err);
        throw err;
      }
    });
  }

  async getHistory(limit: number, before?: string): Promise<HistoryResult> {
    const url = new URL(
      `${this.config.serverUrl}/api/agents/${this.config.agentId}/messages/history`
    );
    url.searchParams.set('limit', String(limit));
    if (before) {
      url.searchParams.set('before', before);
    }

    try {
      const response = await fetch(url.toString(), {
        headers: { 'X-Api-Key': this.config.apiKey },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = (await response.json()) as MessagesPageResponse;
      return {
        messages: data.messages.map((m) => this.mapMessageResponse(m)),
        hasMore: data.hasMore,
      };
    } catch (err) {
      this.notifyError('unknown', err);
      throw err;
    }
  }

  async getMessagesSince(agentId: string, lastMessageId: string, limit?: number): Promise<IncomingPayload[]> {
    const url = new URL(
      `${this.config.serverUrl}/api/agents/${agentId}/messages/since/${lastMessageId}`
    );
    url.searchParams.set('limit', String(limit ?? 100));

    try {
      const response = await fetch(url.toString(), {
        headers: { 'X-Api-Key': this.config.apiKey },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = (await response.json()) as MessageResponse[];
      return data.map((m) => this.mapMessageResponse(m));
    } catch (err) {
      this.notifyError('unknown', err);
      throw err;
    }
  }

  async uploadMedia(file: Uint8Array, fileName: string): Promise<MediaUploadResult> {
    const url = `${this.config.serverUrl}/api/media/upload`;
    const fileObj = new File([file as BlobPart], fileName, { type: inferMimeType(fileName) });
    const formData = new FormData();
    formData.append('file', fileObj);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'X-Api-Key': this.config.apiKey },
        body: formData,
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = (await response.json()) as MediaUploadResult;
      return { mediaUrl: data.mediaUrl, mediaBytes: data.mediaBytes, mediaMime: data.mediaMime, mediaFileName: fileName };
    } catch (err) {
      this.notifyError('upload', err);
      throw err;
    }
  }

  onReceiveMessage(handler: (msg: IncomingPayload) => void): void {
    this.receiveHandlers.push(handler);
  }
  onMessageEdited(handler: (edit: EditPayload) => void): void {
    this.editedHandlers.push(handler);
  }
  onMessageRecalled(handler: (recall: RecallPayload) => void): void {
    this.recalledHandlers.push(handler);
  }
  onUserTyping(handler: (isTyping: boolean) => void): void {
    this.userTypingHandlers.push(handler);
  }
  onConnected(handler: () => void): void {
    this.connectedHandlers.push(handler);
  }
  onDisconnected(handler: (reason: string) => void): void {
    this.disconnectedHandlers.push(handler);
  }
  onError(handler: (err: TransportError) => void): void {
    this.errorHandlers.push(handler);
  }

  private registerEventHandlers(): void {
    if (!this.connection) return;

    this.connection.on(
      'ReceiveMessage',
      (
        messageId: string,
        agentId: string,
        senderType: number,
        content: string,
        sentAt: string,
        contentType: number,
        mediaUrl: string | null,
        mediaBytes: number | null,
        mediaMime: string | null,
        senderDisplayName: string | null,
        mediaFileName: string | null,
      ) => {
        const payload: IncomingPayload = {
          messageId,
          agentId,
          senderType,
          content,
          sentAt,
          contentType: contentType as ContentType,
          mediaUrl: mediaUrl ?? undefined,
          mediaBytes: mediaBytes ?? undefined,
          mediaMime: mediaMime ?? undefined,
          mediaFileName: mediaFileName ?? undefined,
          senderDisplayName: senderDisplayName ?? undefined,
          isDelivered: false,
          isRead: false,
          isRecalled: false,
        };

        if (payload.senderType === 1 && this.pendingResolve) {
          this.pendingResolve({
            messageId: payload.messageId,
            timestamp: payload.sentAt,
          });
        } else if (payload.senderType === 0) {
          this.receiveHandlers.forEach((h) => h(payload));
        }
      }
    );

    this.connection.on(
      'MessageEdited',
      (messageId: string, content: string, contentType: number, editedAt: string) => {
        const edit: EditPayload = {
          messageId,
          agentId: this.config.agentId,
          content,
          contentType: contentType as ContentType,
          editedAt,
        };
        this.editedHandlers.forEach((h) => h(edit));
      }
    );

    this.connection.on('MessageRecalled', (messageId: string) => {
      const recall: RecallPayload = {
        messageId,
        agentId: this.config.agentId,
      };
      this.recalledHandlers.forEach((h) => h(recall));
    });

    this.connection.on('UserTyping', (_userId: string, isTyping: boolean) => {
      this.userTypingHandlers.forEach((h) => h(isTyping));
    });

    this.connection.on('Error', (message: string) => {
      this.errorHandlers.forEach((h) => h({ type: 'unknown', message }));
    });
  }

  private cleanupConnection(): void {
    if (!this.connection) return;
    try {
      this.connection.stop();
    } catch {
      // ignore
    }
    this.connection = null;
    this._isConnected = false;
    this.pendingResolve = null;
    this.sendQueue = Promise.resolve();
  }

  private notifyError(type: TransportError['type'], err: unknown): void {
    const transportErr = toTransportError(type, err);
    this.errorHandlers.forEach((h) => h(transportErr));
  }

  private mapMessageResponse(msg: MessageResponse): IncomingPayload {
    return {
      messageId: msg.id,
      agentId: msg.agentId,
      senderType: msg.senderType,
      content: msg.content,
      sentAt: msg.sentAt,
      contentType: msg.contentType as ContentType,
      mediaUrl: msg.mediaUrl ?? undefined,
      mediaBytes: msg.mediaBytes ?? undefined,
      mediaMime: msg.mediaMime ?? undefined,
      mediaFileName: msg.mediaFileName ?? undefined,
      isDelivered: msg.isDelivered,
      isRead: msg.isRead,
      isRecalled: msg.isRecalled,
      readAt: msg.readAt ?? undefined,
      editedAt: msg.editedAt ?? undefined,
    };
  }
}
