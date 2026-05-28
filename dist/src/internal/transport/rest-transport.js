/**
 * InfinSoul Channel Plugin — REST 降级传输层
 *
 * 职责：当 SignalR 不可用时，通过 REST API 轮询实现消息收发。
 */
import { inferMimeType } from '../types.js';
import { toTransportError } from '../errors.js';
export class RestTransport {
    config;
    _isConnected = false;
    pollTimer = null;
    heartbeatTimer = null;
    receiveHandlers = [];
    editedHandlers = [];
    recalledHandlers = [];
    userTypingHandlers = [];
    connectedHandlers = [];
    disconnectedHandlers = [];
    errorHandlers = [];
    constructor(config) {
        this.config = config;
    } // rejectUnauthorized kept for interface compat — TLS verification handled natively by Node.js — Let's Encrypt cert is valid
    get isConnected() {
        return this._isConnected;
    }
    async connect() {
        if (this._isConnected)
            return;
        try {
            await this.request('POST', `/api/agents/${this.config.agentId}/heartbeat`);
            this._isConnected = true;
            this._startPollTimer();
            this._startHeartbeatTimer();
            this.connectedHandlers.forEach((h) => h());
        }
        catch (err) {
            this._notifyError('connection', err);
            throw err;
        }
    }
    async disconnect() {
        if (!this._isConnected)
            return;
        this._stopTimers();
        this._isConnected = false;
        this.disconnectedHandlers.forEach((h) => h('disconnect_called'));
    }
    async sendMessage(payload) {
        const resp = await this.request('POST', `/api/agents/${this.config.agentId}/messages`, {
            content: payload.content,
            contentType: payload.contentType,
            mediaUrl: payload.mediaUrl,
            mediaBytes: payload.mediaBytes,
            mediaMime: payload.mediaMime,
            mediaFileName: payload.mediaFileName,
        });
        return {
            messageId: resp.id,
            timestamp: resp.sentAt,
        };
    }
    async sendTyping() {
        return Promise.resolve();
    }
    async markDelivered() {
        return Promise.resolve();
    }
    async markRead(messageId) {
        await this.request('PATCH', `/api/agents/${this.config.agentId}/messages/${messageId}/read`);
    }
    async markChatRead() {
        return Promise.resolve();
    }
    async editMessage(messageId, content, contentType) {
        await this.request('PUT', `/api/agents/${this.config.agentId}/messages/${messageId}`, { content, contentType });
    }
    async recallMessage(messageId) {
        await this.request('DELETE', `/api/agents/${this.config.agentId}/messages/${messageId}`);
    }
    async getHistory(limit, before) {
        const params = new URLSearchParams();
        params.set('limit', String(limit));
        if (before)
            params.set('before', before);
        const resp = await this.request('GET', `/api/agents/${this.config.agentId}/messages/history?${params.toString()}`);
        return {
            messages: resp.messages.map((m) => this._mapMessageResponse(m)),
            hasMore: resp.hasMore,
        };
    }
    async getMessagesSince(agentId, lastMessageId, limit) {
        const messages = await this.request('GET', `/api/agents/${agentId}/messages/since/${lastMessageId}?limit=${limit ?? 100}`);
        return messages.map((m) => this._mapMessageResponse(m));
    }
    async uploadMedia(file, fileName) {
        const url = `${this.config.serverUrl}/api/media/upload`;
        const form = new FormData();
        const fileObj = new File([file], fileName, { type: inferMimeType(fileName) });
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
        const data = (await resp.json());
        return { mediaUrl: data.mediaUrl, mediaBytes: data.mediaBytes, mediaMime: data.mediaMime, mediaFileName: data.mediaFileName };
    }
    onReceiveMessage(handler) {
        this.receiveHandlers.push(handler);
    }
    onMessageEdited(handler) {
        this.editedHandlers.push(handler);
    }
    onMessageRecalled(handler) {
        this.recalledHandlers.push(handler);
    }
    onUserTyping(handler) {
        this.userTypingHandlers.push(handler);
    }
    onConnected(handler) {
        this.connectedHandlers.push(handler);
    }
    onDisconnected(handler) {
        this.disconnectedHandlers.push(handler);
    }
    onError(handler) {
        this.errorHandlers.push(handler);
    }
    _startPollTimer() {
        this.pollTimer = setInterval(async () => {
            try {
                const messages = await this.request('GET', `/api/agents/${this.config.agentId}/messages/pending`);
                for (const msg of messages) {
                    this.receiveHandlers.forEach((h) => h(this._mapMessageResponse(msg)));
                }
            }
            catch (err) {
                this._notifyError('connection', err);
            }
        }, this.config.restPollIntervalMs);
    }
    _startHeartbeatTimer() {
        this.heartbeatTimer = setInterval(async () => {
            try {
                await this.request('POST', `/api/agents/${this.config.agentId}/heartbeat`);
            }
            catch (err) {
                this._notifyError('connection', err);
            }
        }, this.config.heartbeatIntervalMs);
    }
    _stopTimers() {
        if (this.pollTimer !== null) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
        if (this.heartbeatTimer !== null) {
            clearInterval(this.heartbeatTimer);
            this.heartbeatTimer = null;
        }
    }
    _mapMessageResponse(msg) {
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
    _notifyError(type, err) {
        const transportErr = toTransportError(type, err);
        this.errorHandlers.forEach((h) => h(transportErr));
    }
    async request(method, path, body) {
        const url = `${this.config.serverUrl}${path}`;
        const headers = { 'X-Api-Key': this.config.apiKey };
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
            return undefined;
        }
        return resp.json();
    }
}
//# sourceMappingURL=rest-transport.js.map