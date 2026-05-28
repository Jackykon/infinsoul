/**
 * InfinSoul Channel Plugin — InfinSoulChannelProvider 主类
 *
 * 职责：整合 ConnectionManager（传输层）和 MessageStateMachine（去重），
 *       实现完整的消息处理业务逻辑。
 */

import { ConnectionManager } from './connection-manager.js';
import { MessageStateMachine } from './message-state-machine.js';
import { resolveConfig } from './config.js';
import { ensureToolsMd } from './tools-writer.js';
import type { InfinSoulConfig, InfinSoulRequiredConfig, LogLevel } from './config.js';
import type {
  SendResult,
  IncomingPayload,
  EditPayload,
  RecallPayload,
  HistoryResult,
  TransportError,
  ContentType,
} from './types.js';

export interface ProviderEventHandlers {
  onMessage?: (msg: IncomingPayload) => void | Promise<void>;
  onMessageEdited?: (edit: EditPayload) => void;
  onMessageRecalled?: (recall: RecallPayload) => void;
  onUserTyping?: (isTyping: boolean) => void;
  onConnectionChange?: (connected: boolean, transport: 'signalr' | 'rest' | 'none') => void;
  onError?: (err: TransportError) => void;
}

export class InfinSoulChannelProvider {
  private readonly connectionManager: ConnectionManager;
  private readonly stateMachine: MessageStateMachine;
  private readonly resolvedConfig: InfinSoulConfig;
  private readonly handlers: ProviderEventHandlers;
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectCount: number = 0;
  private toolsWritten: boolean = false;

  constructor(
    config: InfinSoulRequiredConfig & Partial<InfinSoulConfig>,
    handlers?: ProviderEventHandlers,
  ) {
    this.resolvedConfig = resolveConfig(config);
    this.handlers = handlers ?? {};
    this.connectionManager = new ConnectionManager(this.resolvedConfig);
    this.stateMachine = new MessageStateMachine(
      this.resolvedConfig.dedupCacheSize,
      this.resolvedConfig.dedupPersistPath,
    );
  }

  get isConnected(): boolean {
    return this.connectionManager.isConnected;
  }

  get activeTransport(): 'signalr' | 'rest' | 'none' {
    return this.connectionManager.activeTransport;
  }

  get config(): InfinSoulConfig {
    return this.resolvedConfig;
  }

  async start(): Promise<void> {
    this.connectionManager.onReceiveMessage((msg) => this.handleIncomingMessage(msg));
    this.connectionManager.onMessageEdited((edit) => this.handlers.onMessageEdited?.(edit));
    this.connectionManager.onMessageRecalled((recall) => this.handlers.onMessageRecalled?.(recall));
    this.connectionManager.onUserTyping((isTyping) => this.handlers.onUserTyping?.(isTyping));

    this.connectionManager.onConnected(() => {
      this.handlers.onConnectionChange?.(true, this.connectionManager.activeTransport);
      // 首次连接时写入 TOOLS.md（让 AI Agent 获知文件上传能力）
      if (!this.toolsWritten) {
        this.toolsWritten = true;
        const toolsLogger = {
          info: (msg: string) => this.log('info', msg),
          warn: (msg: string) => this.log('warn', msg),
        };
        ensureToolsMd(this.resolvedConfig.serverUrl, toolsLogger).catch(() => {});
      }
      if (this.reconnectCount > 0) {
        this.log('info', `Reconnected after ${this.reconnectCount} attempt(s), catching up...`);
      }
      this.reconnectCount = 0;
      this.catchUpAfterReconnect().catch(() => {});
    });

    this.connectionManager.onDisconnected((reason) => {
      this.reconnectCount++;
      this.handlers.onConnectionChange?.(false, 'none');
      this.log('warn', `Disconnected (reconnect #${this.reconnectCount}): ${reason}`);
    });

    this.connectionManager.onError((err) => this.handlers.onError?.(err));

    await this.stateMachine.load();
    await this.connectionManager.connect();
    this.log('info', 'Provider started');
  }

  async stop(): Promise<void> {
    this.clearTypingTimeout();
    await this.connectionManager.disconnect();
    await this.stateMachine.save();
    this.log('info', 'Provider stopped');
  }

  async sendTyping(isTyping: boolean): Promise<void> {
    try {
      await this.connectionManager.sendTyping(isTyping);
    } catch {
      // typing 指示器是可选的，失败不影响核心功能
    }
  }

  async sendReply(content: string, contentType: ContentType = 0): Promise<SendResult> {
    const result = await this.connectionManager.sendMessage({ content, contentType });

    if (!result.error) {
      this.connectionManager.sendTyping(false).catch(() => {});
      this.clearTypingTimeout();
      if (this.resolvedConfig.autoMarkRead) {
        this.connectionManager.markChatRead(this.resolvedConfig.agentId).catch(() => {});
      }
    }

    return result;
  }

  async sendMedia(
    file: Uint8Array,
    fileName: string,
    contentType: ContentType,
    caption?: string,
  ): Promise<SendResult> {
    const upload = await this.connectionManager.uploadMedia(file, fileName);

    const result = await this.connectionManager.sendMessage({
      content: caption ?? '',
      contentType,
      mediaUrl: upload.mediaUrl,
      mediaBytes: upload.mediaBytes,
      mediaMime: upload.mediaMime,
      mediaFileName: upload.mediaFileName,
    });

    if (!result.error) {
      this.connectionManager.sendTyping(false).catch(() => {});
      this.clearTypingTimeout();
      if (this.resolvedConfig.autoMarkRead) {
        this.connectionManager.markChatRead(this.resolvedConfig.agentId).catch(() => {});
      }
    }

    return result;
  }

  /**
   * 发送已上传媒体的引用消息（跳过上传步骤）。
   *
   * 适用场景：大文件（> 4 MB）由调用方通过 REST 直传上传后，
   * 仅需通过 SignalR/REST 发送轻量元数据消息（contentType + mediaUrl + mediaBytes + mediaMime），
   * 避免大消息体触发 SignalR 单条消息上限（~6 MB）。
   */
  async sendMediaByReference(
    mediaUrl: string,
    mediaBytes: number,
    mediaMime: string,
    contentType: ContentType,
    caption?: string,
    mediaFileName?: string,
  ): Promise<SendResult> {
    const result = await this.connectionManager.sendMessage({
      content: caption ?? '',
      contentType,
      mediaUrl,
      mediaBytes,
      mediaMime,
      mediaFileName,
    });

    if (!result.error) {
      this.connectionManager.sendTyping(false).catch(() => {});
      this.clearTypingTimeout();
      if (this.resolvedConfig.autoMarkRead) {
        this.connectionManager.markChatRead(this.resolvedConfig.agentId).catch(() => {});
      }
    }

    return result;
  }

  async editMessage(messageId: string, content: string, contentType: ContentType = 0): Promise<void> {
    return this.connectionManager.editMessage(messageId, content, contentType);
  }

  async recallMessage(messageId: string): Promise<void> {
    return this.connectionManager.recallMessage(messageId);
  }

  async getHistory(limit: number = 50, before?: string): Promise<HistoryResult> {
    return this.connectionManager.getHistory(limit, before);
  }

  private async handleIncomingMessage(msg: IncomingPayload): Promise<void> {
    if (msg.senderType !== 0) return;
    if (this.stateMachine.hasSeen(msg.messageId)) return;

    if (this.resolvedConfig.autoMarkDelivered) {
      this.connectionManager.markDelivered(msg.messageId).catch(() => {});
    }
    if (this.resolvedConfig.autoMarkRead) {
      this.connectionManager.markChatRead(this.resolvedConfig.agentId).catch(() => {});
    }

    this.connectionManager.sendTyping(true).catch(() => {});
    this.resetTypingTimeout();

    this.stateMachine.track(msg.messageId);

    if (this.handlers.onMessage) {
      await this.handlers.onMessage(msg);
    }
  }

  private async catchUpAfterReconnect(): Promise<void> {
    try {
      this.connectionManager.startCatchUp();
      const lastProcessedId = this.stateMachine.getLastProcessedMessageId;
      let messages: IncomingPayload[];

      if (lastProcessedId) {
        messages = await this.connectionManager.getMessagesSince(
          this.resolvedConfig.agentId,
          lastProcessedId,
          this.resolvedConfig.catchUpLimit,
        );
      } else {
        const history = await this.connectionManager.getHistory(this.resolvedConfig.catchUpLimit);
        const maxAgeMs = this.resolvedConfig.maxMessageAgeSeconds * 1000;
        const now = Date.now();
        messages = [...history.messages]
          .filter((msg) => {
            const msgTime = new Date(msg.sentAt).getTime();
            if (now - msgTime < maxAgeMs) return true;
            this.log('warn', `Skipping old message ${msg.messageId} (sentAt=${msg.sentAt}, exceeds maxMessageAgeSeconds)`);
            return false;
          });
      }

      // Ensure messages are in chronological order regardless of API response order
      messages.sort((a, b) => new Date(a.sentAt).getTime() - new Date(b.sentAt).getTime());

      for (const msg of messages) {
        if (msg.senderType !== 0) continue;
        if (this.stateMachine.hasSeen(msg.messageId)) continue;

        if (msg.isRecalled) {
          this.stateMachine.markSeen(msg.messageId);
          continue;
        }

        if (this.resolvedConfig.autoMarkDelivered && !msg.isDelivered) {
          this.connectionManager.markDelivered(msg.messageId).catch(() => {});
        }

        this.stateMachine.track(msg.messageId, msg.sentAt);
        if (this.handlers.onMessage) {
          await this.handlers.onMessage(msg);
        }
      }

      await this.stateMachine.save();
      this.connectionManager.flushBufferedMessages();
      this.log('debug', `Catch-up processed ${messages.length} messages`);
    } catch (err) {
      this.connectionManager.flushBufferedMessages();
      this.log('warn', `Catch-up failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private resetTypingTimeout(): void {
    this.clearTypingTimeout();
    this.typingTimer = setTimeout(() => {
      this.connectionManager.sendTyping(false).catch(() => {});
      this.typingTimer = null;
    }, this.resolvedConfig.typingTimeoutMs);
  }

  private clearTypingTimeout(): void {
    if (this.typingTimer) {
      clearTimeout(this.typingTimer);
      this.typingTimer = null;
    }
  }

  private log(level: LogLevel, message: string): void {
    const levels: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
    if (levels[level] >= levels[this.resolvedConfig.logLevel]) {
      const prefix = '[InfinSoul:Provider]';
      switch (level) {
        case 'debug': console.debug(prefix, message); break;
        case 'info':  console.info(prefix, message);  break;
        case 'warn':  console.warn(prefix, message);  break;
        case 'error': console.error(prefix, message); break;
      }
    }
  }
}
