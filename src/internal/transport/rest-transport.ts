/**
 * InfinSoul Channel Plugin — REST 降级传输层
 *
 * 职责：当 SignalR 不可用时，通过 REST API 轮询实现消息收发。
 */

import type { InfinSoulConfig } from '../config.js';
import type { ITransport } from './interface.js';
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
import { toTransportError } from '../errors.js';

interface UploadResponse {
  mediaUrl: string;
  mediaBytes: number;
  mediaMime: string;
  mediaFileName: string;
}

export class RestTransport implements ITransport {
  private _isConnected = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  private receiveHandlers: Array<(msg: IncomingPayload) => void> = [];
  private editedHandlers: Array<(edit: EditPayload) => void> = [];
  private recalledHandlers: Array<(recall: RecallPayload) => void> = [];
  private userTypingHandlers: Array<(isTyping: boolean) => void> = [];
  private connectedHandlers: Array<() => void> = [];
  private disconnectedHandlers: Array<(reason: string) => void> = [];
  private errorHandlers: Array<(err: TransportError) => void> = [];

  constructor(private readonly config: InfinSoulConfig) {} // rejectUnauthorized kept for interface compat — TLS verification handled natively by Node.js — Let's Encrypt cert is valid

  get isConnected(): boolean {
    return this._isConnected;
  }

  async connect(): Promise<void> {
    if (this._isConnected) return;

    try {
      await this.request('POST', `/api/agents/${this.config.agentId}/heartbeat`);
      this._isConnected = true;
      this._startPollTimer();
      this._startHeartbeatTimer();
      this.connectedHandlers.forEach((h) => h());
    } catch (err) {
      this._notifyError('connection', err);
      throw err;
    }
  }

  async disconnect(): Promise<void> {
    if (!this._isConnected) return;

    this._stopTimers();
    this._isConnected = false;

    this.disconnectedHandlers.forEach((h) => h('disconnect_called'));
  }

  async sendMessage(payload: SendPayload): Promise<SendResult> {
    const resp = await this.request<MessageResponse>(
      'POST',
      `/api/agents/${this.config.agentId}/messages`,
      {
        content: payload.content,
        contentType: payload.contentType,
        mediaUrl: payload.mediaUrl,
        mediaBytes: payload.mediaBytes,
        mediaMime: payload.mediaMime,
        mediaFileName: payload.mediaFileName,
      },
    );
    return {
      messageId: resp.id,
      timestamp: resp.sentAt,
    };
  }

  async sendTyping(): Promise<void> {
    return Promise.resolve();
  }

  async markDelivered(): Promise<void> {
    return Promise.resolve();
  }

  async markRead(messageId: string): Promise<void> {
    await this.request(
      'PATCH',
      `/api/agents/${this.config.agentId}/messages/${messageId}/read`,
    );
  }

  async markChatRead(): Promise<void> {
    return Promise.resolve();
  }

  async editMessage(
    messageId: string,
    content: string,
    contentType: ContentType,
  ): Promise<void> {
    await this.request(
      'PUT',
      `/api/agents/${this.config.agentId}/messages/${messageId}`,
      { content, contentType },
    );
  }

  async recallMessage(messageId: string): Promise<void> {
    await this.request(
      'DELETE',
      `/api/agents/${this.config.agentId}/messages/${messageId}`,
    );
  }

  async getHistory(limit: number, before?: string): Promise<HistoryResult> {
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    if (before) params.set('before', before);
    const resp = await this.request<MessagesPageResponse>(
      'GET',
      `/api/agents/${this.config.agentId}/messages/history?${params.toString()}`,
    );
    return {
      messages: resp.messages.map((m) => this._mapMessageResponse(m)),
      hasMore: resp.hasMore,
    };
  }

  async getMessagesSince(agentId: string, lastMessageId: string, limit?: number): Promise<IncomingPayload[]> {
    const messages = await this.request<MessageResponse[]>(
      'GET',
      `/api/agents/${agentId}/messages/since/${lastMessageId}?limit=${limit ?? 100}`,
    );
    return messages.map((m) => this._mapMessageResponse(m));
  }

  async uploadMedia(file: Uint8Array, fileName: string): Promise<MediaUploadResult> {
    const url = `${this.config.serverUrl}/api/media/upload`;
    const form = new FormData();
    const fileObj = new File([file as BlobPart], fileName, { type: inferMimeType(fileName) });
    form.append('file', fileObj);

    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'X-Api-Key': this.config.apiKey },
      body: form,
    });

    if (!resp.ok) {
      const err = new Error(`HTTP ${resp.status}: ${resp.statusText}`);
      this._notifyError('upload', err);
      throw err;
    }

    const data = (await resp.json()) as UploadResponse;
    return { mediaUrl: data.mediaUrl, mediaBytes: data.mediaBytes, mediaMime: data.mediaMime, mediaFileName: data.mediaFileName };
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

  private _startPollTimer(): void {
    this.pollTimer = setInterval(async () => {
      try {
        const messages = await this.request<MessageResponse[]>(
          'GET',
          `/api/agents/${this.config.agentId}/messages/pending`,
        );
        for (const msg of messages) {
          this.receiveHandlers.forEach((h) => h(this._mapMessageResponse(msg)));
        }
      } catch (err) {
        this._notifyError('connection', err);
      }
    }, this.config.restPollIntervalMs);
  }

  private _startHeartbeatTimer(): void {
    this.heartbeatTimer = setInterval(async () => {
      try {
        await this.request('POST', `/api/agents/${this.config.agentId}/heartbeat`);
      } catch (err) {
        this._notifyError('connection', err);
      }
    }, this.config.heartbeatIntervalMs);
  }

  private _stopTimers(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private _mapMessageResponse(msg: MessageResponse): IncomingPayload {
    return {
      messageId: msg.id,
      agentId: msg.agentId,
      senderType: msg.senderType,
      content: msg.content,
      contentType: msg.contentType,
      sentAt: msg.sentAt,
      mediaUrl: msg.mediaUrl ?? undefined,
      mediaBytes: msg.mediaBytes ?? undefined,
      mediaMime: msg.mediaMime ?? undefined,
      mediaFileName: msg.mediaFileName ?? undefined,
      senderDisplayName: msg.senderDisplayName ?? undefined,
      isDelivered: msg.isDelivered,
      isRead: msg.isRead,
      isRecalled: msg.isRecalled,
      readAt: msg.readAt ?? undefined,
      editedAt: msg.editedAt ?? undefined,
    };
  }

  private _notifyError(type: TransportError['type'], err: unknown): void {
    const transportErr = toTransportError(type, err);
    this.errorHandlers.forEach((h) => h(transportErr));
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.config.serverUrl}${path}`;
    const headers: Record<string, string> = { 'X-Api-Key': this.config.apiKey };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${resp.statusText}`);
    }
    if (resp.status === 204) {
      return undefined as T;
    }
    return resp.json() as Promise<T>;
  }
}
