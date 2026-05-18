/**
 * InfinSoul Channel Plugin — 连接管理器
 *
 * 职责：协调 SignalRTransport 与 RestTransport，实现自动重连、降级切换、自动回切。
 */
import { SignalRTransport } from './transport/signalr-transport.js';
import { RestTransport } from './transport/rest-transport.js';
import { ConnectionError } from './errors.js';
export class ConnectionManager {
    config;
    _deps;
    _activeTransport = 'none';
    signalrTransport = null;
    restTransport = null;
    reconnecting = false;
    manuallyDisconnecting = false;
    signalrRecoveryTimer = null;
    degradedSince = null;
    degradedWarningIssued = false;
    receiveHandlers = [];
    editedHandlers = [];
    recalledHandlers = [];
    userTypingHandlers = [];
    connectedHandlers = [];
    disconnectedHandlers = [];
    errorHandlers = [];
    transportChangeHandlers = [];
    catchingUp = false;
    bufferedMessages = [];
    constructor(config, _deps) {
        this.config = config;
        this._deps = _deps;
    }
    get activeTransport() {
        return this._activeTransport;
    }
    get isConnected() {
        return this.currentTransport?.isConnected ?? false;
    }
    async connect() {
        if (this.isConnected) {
            throw new Error('Connection already established');
        }
        this.log('info', 'Attempting SignalR connection...');
        try {
            const signalrConfig = { ...this.config, reconnectDelays: [] };
            this.signalrTransport = this._deps?.createSignalR
                ? this._deps.createSignalR(signalrConfig)
                : new SignalRTransport(signalrConfig);
            await this.signalrTransport.connect();
            this._activeTransport = 'signalr';
            this.rebindEvents(this.signalrTransport);
            this.connectedHandlers.forEach((h) => h());
            this.log('info', 'SignalR connected');
        }
        catch (err) {
            this.log('warn', `SignalR connection failed: ${err instanceof Error ? err.message : String(err)}`);
            this.log('info', 'Falling back to REST transport...');
            try {
                this.restTransport = this._deps?.createRest
                    ? this._deps.createRest(this.config)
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
            }
            catch (restErr) {
                this.log('error', `REST connection also failed: ${restErr instanceof Error ? restErr.message : String(restErr)}`);
                throw new ConnectionError('All transports failed', restErr);
            }
        }
    }
    async disconnect() {
        this.manuallyDisconnecting = true;
        this.stopSignalRRecovery();
        this.degradedSince = null;
        this.degradedWarningIssued = false;
        if (this.signalrTransport) {
            await this.signalrTransport.disconnect().catch(() => { });
            this.signalrTransport = null;
        }
        if (this.restTransport) {
            await this.restTransport.disconnect().catch(() => { });
            this.restTransport = null;
        }
        this._activeTransport = 'none';
        this.reconnecting = false;
        this.manuallyDisconnecting = false;
    }
    async sendMessage(payload) {
        if (!this.currentTransport) {
            return { messageId: '', timestamp: new Date().toISOString(), error: 'not connected' };
        }
        return this.currentTransport.sendMessage(payload);
    }
    async sendTyping(isTyping) {
        if (!this.currentTransport)
            return Promise.resolve();
        return this.currentTransport.sendTyping(isTyping);
    }
    async markDelivered(messageId) {
        if (!this.currentTransport)
            return Promise.resolve();
        return this.currentTransport.markDelivered(messageId);
    }
    async markRead(messageId) {
        if (!this.currentTransport)
            return Promise.resolve();
        return this.currentTransport.markRead(messageId);
    }
    async markChatRead(agentId) {
        if (!this.currentTransport)
            return Promise.resolve();
        return this.currentTransport.markChatRead(agentId);
    }
    async editMessage(messageId, content, contentType) {
        if (!this.currentTransport)
            throw new Error('not connected');
        return this.currentTransport.editMessage(messageId, content, contentType);
    }
    async recallMessage(messageId) {
        if (!this.currentTransport)
            throw new Error('not connected');
        return this.currentTransport.recallMessage(messageId);
    }
    async getHistory(limit, before) {
        if (!this.currentTransport)
            throw new Error('not connected');
        return this.currentTransport.getHistory(limit, before);
    }
    async getMessagesSince(agentId, lastMessageId, limit) {
        if (!this.currentTransport)
            throw new Error('not connected');
        return this.currentTransport.getMessagesSince(agentId, lastMessageId, limit);
    }
    async uploadMedia(file, fileName) {
        if (!this.currentTransport)
            throw new Error('not connected');
        return this.currentTransport.uploadMedia(file, fileName);
    }
    onReceiveMessage(handler) {
        this.receiveHandlers.push(handler);
    }
    onMessageEdited(handler) {
        this.editedHandlers.push(handler);
        this.currentTransport?.onMessageEdited(handler);
    }
    onMessageRecalled(handler) {
        this.recalledHandlers.push(handler);
        this.currentTransport?.onMessageRecalled(handler);
    }
    onUserTyping(handler) {
        this.userTypingHandlers.push(handler);
        this.currentTransport?.onUserTyping(handler);
    }
    onConnected(handler) {
        this.connectedHandlers.push(handler);
        this.currentTransport?.onConnected(handler);
    }
    onDisconnected(handler) {
        this.disconnectedHandlers.push(handler);
    }
    onError(handler) {
        this.errorHandlers.push(handler);
        this.currentTransport?.onError(handler);
    }
    onTransportChange(handler) {
        this.transportChangeHandlers.push(handler);
    }
    startCatchUp() {
        if (this.catchingUp) {
            return;
        }
        this.catchingUp = true;
        this.bufferedMessages = [];
    }
    flushBufferedMessages() {
        this.bufferedMessages.sort((a, b) => new Date(a.sentAt).getTime() - new Date(b.sentAt).getTime());
        for (const msg of this.bufferedMessages) {
            this.receiveHandlers.forEach((h) => h(msg));
        }
        this.bufferedMessages = [];
        this.catchingUp = false;
    }
    get currentTransport() {
        if (this._activeTransport === 'signalr')
            return this.signalrTransport;
        if (this._activeTransport === 'rest')
            return this.restTransport;
        return null;
    }
    async handleDisconnect(reason) {
        if (this.manuallyDisconnecting)
            return;
        if (this.reconnecting || this._activeTransport !== 'signalr')
            return;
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
                const signalrConfig = { ...this.config, reconnectDelays: [] };
                this.signalrTransport = this._deps?.createSignalR
                    ? this._deps.createSignalR(signalrConfig)
                    : new SignalRTransport(signalrConfig);
                await this.signalrTransport.connect();
                this._activeTransport = 'signalr';
                this.rebindEvents(this.signalrTransport);
                this.reconnecting = false;
                this.log('info', 'SignalR reconnected successfully');
                this.connectedHandlers.forEach((h) => h());
                return;
            }
            catch {
                this.log('debug', `Reconnect attempt ${attempt + 1}/${maxAttempts} failed (delay was ${delay}ms)`);
            }
        }
        this.log('warn', 'All SignalR reconnect attempts failed, switching to REST');
        if (this.signalrTransport) {
            await this.signalrTransport.disconnect().catch(() => { });
            this.signalrTransport = null;
        }
        try {
            this.restTransport = this._deps?.createRest
                ? this._deps.createRest(this.config)
                : new RestTransport(this.config);
            await this.restTransport.connect();
            this._activeTransport = 'rest';
            this.degradedSince = Date.now();
            this.degradedWarningIssued = false;
            this.rebindEvents(this.restTransport);
            this.startSignalRRecovery();
            this.transportChangeHandlers.forEach((h) => h('rest'));
            this.log('info', 'Switched to REST transport (degraded mode)');
        }
        catch (restErr) {
            this.log('error', `REST fallback failed: ${restErr instanceof Error ? restErr.message : String(restErr)}`);
            this._activeTransport = 'none';
            this.disconnectedHandlers.forEach((h) => h('all transports failed'));
        }
        finally {
            this.reconnecting = false;
        }
    }
    startSignalRRecovery() {
        if (this.signalrRecoveryTimer !== null)
            return;
        this.signalrRecoveryTimer = setInterval(async () => {
            if (this._activeTransport !== 'rest')
                return;
            if (!this.degradedWarningIssued &&
                this.degradedSince !== null &&
                Date.now() - this.degradedSince > 10 * 60 * 1000) {
                this.log('warn', 'SignalR unavailable for over 10 minutes, running in REST degraded mode');
                this.degradedWarningIssued = true;
            }
            try {
                const signalrConfig = { ...this.config, reconnectDelays: [] };
                const newSignalR = this._deps?.createSignalR
                    ? this._deps.createSignalR(signalrConfig)
                    : new SignalRTransport(signalrConfig);
                await newSignalR.connect();
                if (this.restTransport) {
                    await this.restTransport.disconnect().catch(() => { });
                    this.restTransport = null;
                }
                this.stopSignalRRecovery();
                this.signalrTransport = newSignalR;
                this._activeTransport = 'signalr';
                this.degradedSince = null;
                this.degradedWarningIssued = false;
                this.rebindEvents(newSignalR);
                this.log('info', 'Recovered to SignalR transport');
                this.connectedHandlers.forEach((h) => h());
                this.transportChangeHandlers.forEach((h) => h('signalr'));
            }
            catch {
                this.log('debug', 'SignalR recovery attempt failed, will retry...');
            }
        }, this._deps?.recoveryIntervalMs ?? 30_000);
    }
    stopSignalRRecovery() {
        if (this.signalrRecoveryTimer !== null) {
            clearInterval(this.signalrRecoveryTimer);
            this.signalrRecoveryTimer = null;
        }
    }
    rebindEvents(transport) {
        transport.onReceiveMessage((msg) => this.dispatchMessage(msg));
        this.editedHandlers.forEach((h) => transport.onMessageEdited(h));
        this.recalledHandlers.forEach((h) => transport.onMessageRecalled(h));
        this.userTypingHandlers.forEach((h) => transport.onUserTyping(h));
        this.connectedHandlers.forEach((h) => transport.onConnected(h));
        this.errorHandlers.forEach((h) => transport.onError(h));
        transport.onDisconnected((reason) => this.handleDisconnect(reason));
    }
    dispatchMessage(msg) {
        if (this.catchingUp) {
            this.bufferedMessages.push(msg);
            return;
        }
        this.receiveHandlers.forEach((h) => h(msg));
    }
    log(level, message) {
        const levels = { debug: 0, info: 1, warn: 2, error: 3 };
        if (levels[level] >= levels[this.config.logLevel]) {
            const prefix = `[InfinSoul:${this._activeTransport}]`;
            switch (level) {
                case 'debug':
                    console.debug(prefix, message);
                    break;
                case 'info':
                    console.info(prefix, message);
                    break;
                case 'warn':
                    console.warn(prefix, message);
                    break;
                case 'error':
                    console.error(prefix, message);
                    break;
            }
        }
    }
}
//# sourceMappingURL=connection-manager.js.map