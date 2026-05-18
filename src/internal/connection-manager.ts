/**
 * InfinSoul Channel Plugin — 连接管理器
 *
 * 职责：协调 SignalRTransport 与 RestTransport，实现自动重连、降级切换、自动回切。
 */

import type { InfinSoulConfig, LogLevel } from './config.js';
import type { ITransport } from './transport/interface.js';
import { SignalRTransport } from './transport/signalr-transport.js';
import { RestTransport } from './transport/rest-transport.js';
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
} from './types.js';
import { ConnectionError } from './errors.js';

export class ConnectionManager implements ITransport {
  private _activeTransport: 'signalr' | 'rest' | 'none' = 'none';
  private signalrTransport: SignalRTransport | null = null;
  private restTransport: RestTransport | null = null;
  private reconnecting = false;
  private manuallyDisconnecting = false;
  private signalrRecoveryTimer: ReturnType<typeof setInterval> | null = null;
  private degradedSince: number | null = null;
  private degradedWarningIssued = false;

  private receiveHandlers: Array<(msg: IncomingPayload) => void> = [];
  private editedHandlers: Array<(edit: EditPayload) => void> = [];
  private recalledHandlers: Array<(recall: RecallPayload) => void> = [];
  private userTypingHandlers: Array<(isTyping: boolean) => void> = [];
  private connectedHandlers: Array<() => void> = [];
  private disconnectedHandlers: Array<(reason: string) => void> = [];
  private errorHandlers: Array<(err: TransportError) => void> = [];
  private transportChangeHandlers: Array<(transport: 'signalr' | 'rest') => void> = [];

  private catchingUp = false;
  private bufferedMessages: IncomingPayload[] = [];

  constructor(
    private readonly config: InfinSoulConfig,
    private readonly _deps?: {
      createSignalR?: (config: InfinSoulConfig) => ITransport;
      createRest?: (config: InfinSoulConfig) => ITransport;
      recoveryIntervalMs?: number;
    },
  ) {}

  get activeTransport(): 'signalr' | 'rest' | 'none' {
    return this._activeTransport;
  }

  get isConnected(): boolean {
    return this.currentTransport?.isConnected ?? false;
  }

  async connect(): Promise<void> {
    if (this.isConnected) {
      throw new Error('Connection already established');
    }

    this.log('info', 'Attempting SignalR connection...');

    try {
      const signalrConfig = { ...this.config, reconnectDelays: [] as number[] };
      this.signalrTransport = this._deps?.createSignalR
        ? this._deps.createSignalR(signalrConfig) as SignalRTransport
        : new SignalRTransport(signalrConfig);
      await this.signalrTransport.connect();
      this._activeTransport = 'signalr';
      this.rebindEvents(this.signalrTransport);
      this.connectedHandlers.forEach((h) => h());
      this.log('info', 'SignalR connected');
    } catch (err) {
      this.log('warn', `SignalR connection failed: ${err instanceof Error ? err.message : String(err)}`);
      this.log('info', 'Falling back to REST transport...');

      try {
        this.restTransport = this._deps?.createRest
          ? this._deps.createRest(this.config) as RestTransport
          : new RestTransport(this.config);
        await this.restTransport.connect();
        this._activeTransport = 'rest';
        this.degradedSince = Date.now();
        this.degradedWarningIssued = false;
        this.rebindEvents(this.restTransport);
        this.startSignalRRecovery();
        this.connectedHandlers.forEach((h) => h());
        this.transportChangeHandlers.forEach((h) => h('rest'));
        this.log('info', 'REST transport connected (degraded mode)');
      } catch (restErr) {
        this.log('error', `REST connection also failed: ${restErr instanceof Error ? restErr.message : String(restErr)}`);
        throw new ConnectionError('All transports failed', restErr);
      }
    }
  }

  async disconnect(): Promise<void> {
    this.manuallyDisconnecting = true;
    this.stopSignalRRecovery();
    this.degradedSince = null;
    this.degradedWarningIssued = false;

    if (this.signalrTransport) {
      await this.signalrTransport.disconnect().catch(() => {});
      this.signalrTransport = null;
    }
    if (this.restTransport) {
      await this.restTransport.disconnect().catch(() => {});
      this.restTransport = null;
    }

    this._activeTransport = 'none';
    this.reconnecting = false;
    this.manuallyDisconnecting = false;
  }

  async sendMessage(payload: SendPayload): Promise<SendResult> {
    if (!this.currentTransport) {
      return { messageId: '', timestamp: new Date().toISOString(), error: 'not connected' };
    }
    return this.currentTransport.sendMessage(payload);
  }

  async sendTyping(isTyping: boolean): Promise<void> {
    if (!this.currentTransport) return Promise.resolve();
    return this.currentTransport.sendTyping(isTyping);
  }

  async markDelivered(messageId: string): Promise<void> {
    if (!this.currentTransport) return Promise.resolve();
    return this.currentTransport.markDelivered(messageId);
  }

  async markRead(messageId: string): Promise<void> {
    if (!this.currentTransport) return Promise.resolve();
    return this.currentTransport.markRead(messageId);
  }

  async markChatRead(agentId: string): Promise<void> {
    if (!this.currentTransport) return Promise.resolve();
    return this.currentTransport.markChatRead(agentId);
  }

  async editMessage(messageId: string, content: string, contentType: ContentType): Promise<void> {
    if (!this.currentTransport) throw new Error('not connected');
    return this.currentTransport.editMessage(messageId, content, contentType);
  }

  async recallMessage(messageId: string): Promise<void> {
    if (!this.currentTransport) throw new Error('not connected');
    return this.currentTransport.recallMessage(messageId);
  }

  async getHistory(limit: number, before?: string): Promise<HistoryResult> {
    if (!this.currentTransport) throw new Error('not connected');
    return this.currentTransport.getHistory(limit, before);
  }

  async getMessagesSince(agentId: string, lastMessageId: string, limit?: number): Promise<IncomingPayload[]> {
    if (!this.currentTransport) throw new Error('not connected');
    return this.currentTransport.getMessagesSince(agentId, lastMessageId, limit);
  }

  async uploadMedia(file: Uint8Array, fileName: string): Promise<MediaUploadResult> {
    if (!this.currentTransport) throw new Error('not connected');
    return this.currentTransport.uploadMedia(file, fileName);
  }

  onReceiveMessage(handler: (msg: IncomingPayload) => void): void {
    this.receiveHandlers.push(handler);
  }
  onMessageEdited(handler: (edit: EditPayload) => void): void {
    this.editedHandlers.push(handler);
    this.currentTransport?.onMessageEdited(handler);
  }
  onMessageRecalled(handler: (recall: RecallPayload) => void): void {
    this.recalledHandlers.push(handler);
    this.currentTransport?.onMessageRecalled(handler);
  }
  onUserTyping(handler: (isTyping: boolean) => void): void {
    this.userTypingHandlers.push(handler);
    this.currentTransport?.onUserTyping(handler);
  }
  onConnected(handler: () => void): void {
    this.connectedHandlers.push(handler);
    this.currentTransport?.onConnected(handler);
  }
  onDisconnected(handler: (reason: string) => void): void {
    this.disconnectedHandlers.push(handler);
  }
  onError(handler: (err: TransportError) => void): void {
    this.errorHandlers.push(handler);
    this.currentTransport?.onError(handler);
  }
  onTransportChange(handler: (transport: 'signalr' | 'rest') => void): void {
    this.transportChangeHandlers.push(handler);
  }

  startCatchUp(): void {
    if (this.catchingUp) {
      return;
    }
    this.catchingUp = true;
    this.bufferedMessages = [];
  }

  flushBufferedMessages(): void {
    this.bufferedMessages.sort((a, b) =>
      new Date(a.sentAt).getTime() - new Date(b.sentAt).getTime()
    );
    for (const msg of this.bufferedMessages) {
      this.receiveHandlers.forEach((h) => h(msg));
    }
    this.bufferedMessages = [];
    this.catchingUp = false;
  }

  private get currentTransport(): ITransport | null {
    if (this._activeTransport === 'signalr') return this.signalrTransport;
    if (this._activeTransport === 'rest') return this.restTransport;
    return null;
  }

  private async handleDisconnect(reason: string): Promise<void> {
    if (this.manuallyDisconnecting) return;
    if (this.reconnecting || this._activeTransport !== 'signalr') return;

    this.reconnecting = true;

    const delays = this.config.reconnectDelays;
    const maxAttempts = this.config.maxReconnectAttempts;

    this.log('warn', `SignalR disconnected: ${reason}. Starting reconnect (max ${maxAttempts} attempts with exponential backoff)...`);
    this.disconnectedHandlers.forEach((h) => h(reason));

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const delay = delays[attempt] ?? delays[delays.length - 1] ?? 0;
      if (delay > 0) {
        await new Promise((r) => setTimeout(r, delay));
      }

      try {
        const signalrConfig = { ...this.config, reconnectDelays: [] as number[] };
        this.signalrTransport = this._deps?.createSignalR
          ? this._deps.createSignalR(signalrConfig) as SignalRTransport
          : new SignalRTransport(signalrConfig);
        await this.signalrTransport.connect();
        this._activeTransport = 'signalr';
        this.rebindEvents(this.signalrTransport);
        this.reconnecting = false;
        this.log('info', 'SignalR reconnected successfully');
        this.connectedHandlers.forEach((h) => h());
        return;
      } catch {
        this.log('debug', `Reconnect attempt ${attempt + 1}/${maxAttempts} failed (delay was ${delay}ms)`);
      }
    }

    this.log('warn', 'All SignalR reconnect attempts failed, switching to REST');

    if (this.signalrTransport) {
      await this.signalrTransport.disconnect().catch(() => {});
      this.signalrTransport = null;
    }

    try {
      this.restTransport = this._deps?.createRest
        ? this._deps.createRest(this.config) as RestTransport
        : new RestTransport(this.config);
      await this.restTransport.connect();
      this._activeTransport = 'rest';
      this.degradedSince = Date.now();
      this.degradedWarningIssued = false;
      this.rebindEvents(this.restTransport);
      this.startSignalRRecovery();
      this.transportChangeHandlers.forEach((h) => h('rest'));
      this.log('info', 'Switched to REST transport (degraded mode)');
    } catch (restErr) {
      this.log('error', `REST fallback failed: ${restErr instanceof Error ? restErr.message : String(restErr)}`);
      this._activeTransport = 'none';
      this.disconnectedHandlers.forEach((h) => h('all transports failed'));
    } finally {
      this.reconnecting = false;
    }
  }

  private startSignalRRecovery(): void {
    if (this.signalrRecoveryTimer !== null) return;

    this.signalrRecoveryTimer = setInterval(async () => {
      if (this._activeTransport !== 'rest') return;

      if (
        !this.degradedWarningIssued &&
        this.degradedSince !== null &&
        Date.now() - this.degradedSince > 10 * 60 * 1000
      ) {
        this.log('warn', 'SignalR unavailable for over 10 minutes, running in REST degraded mode');
        this.degradedWarningIssued = true;
      }

      try {
        const signalrConfig = { ...this.config, reconnectDelays: [] as number[] };
        const newSignalR = this._deps?.createSignalR
          ? this._deps.createSignalR(signalrConfig)
          : new SignalRTransport(signalrConfig);
        await newSignalR.connect();

        if (this.restTransport) {
          await this.restTransport.disconnect().catch(() => {});
          this.restTransport = null;
        }
        this.stopSignalRRecovery();
        this.signalrTransport = newSignalR as SignalRTransport;
        this._activeTransport = 'signalr';
        this.degradedSince = null;
        this.degradedWarningIssued = false;
        this.rebindEvents(newSignalR);

        this.log('info', 'Recovered to SignalR transport');
        this.connectedHandlers.forEach((h) => h());
        this.transportChangeHandlers.forEach((h) => h('signalr'));
      } catch {
        this.log('debug', 'SignalR recovery attempt failed, will retry...');
      }
    }, this._deps?.recoveryIntervalMs ?? 30_000);
  }

  private stopSignalRRecovery(): void {
    if (this.signalrRecoveryTimer !== null) {
      clearInterval(this.signalrRecoveryTimer);
      this.signalrRecoveryTimer = null;
    }
  }

  private rebindEvents(transport: ITransport): void {
    transport.onReceiveMessage((msg) => this.dispatchMessage(msg));
    this.editedHandlers.forEach((h) => transport.onMessageEdited(h));
    this.recalledHandlers.forEach((h) => transport.onMessageRecalled(h));
    this.userTypingHandlers.forEach((h) => transport.onUserTyping(h));
    this.connectedHandlers.forEach((h) => transport.onConnected(h));
    this.errorHandlers.forEach((h) => transport.onError(h));
    transport.onDisconnected((reason) => this.handleDisconnect(reason));
  }

  private dispatchMessage(msg: IncomingPayload): void {
    if (this.catchingUp) {
      this.bufferedMessages.push(msg);
      return;
    }
    this.receiveHandlers.forEach((h) => h(msg));
  }

  private log(level: LogLevel, message: string): void {
    const levels: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
    if (levels[level] >= levels[this.config.logLevel]) {
      const prefix = `[InfinSoul:${this._activeTransport}]`;
      switch (level) {
        case 'debug': console.debug(prefix, message); break;
        case 'info':  console.info(prefix, message);  break;
        case 'warn':  console.warn(prefix, message);  break;
        case 'error': console.error(prefix, message); break;
      }
    }
  }
}
