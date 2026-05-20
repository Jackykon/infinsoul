# @infinsoul/openclaw-channel

InfinSoul AI Agent 的 OpenClaw Channel Plugin 适配器。通过本插件，可将 InfinSoul 手机 App 接入 OpenClaw 消息通道，实现 OpenClaw AI 与用户手机之间的双向消息收发（文本、Markdown、图片、文件、语音）。

## 文件结构

```
@infinsoul/openclaw-channel/
├── package.json              # 插件元数据（含 openclaw 字段）
├── openclaw.plugin.json      # OpenClaw 插件清单（配置 Schema + UI 提示）
├── tsconfig.json             # TypeScript 编译配置
├── index.js                  # JS 兼容入口（手写，供无法编译 TS 的环境）
├── example-config.json       # 配置示例（含测试环境值）
├── README.md                 # 本文件
└── src/
    ├── index.ts              # 主入口 — defineChannelPluginEntry
    ├── channel.ts            # Channel Plugin — createChatChannelPlugin + createChannelPluginBase
    └── setup-entry.ts        # 设置入口 — defineSetupPluginEntry
```

## 架构说明

本插件严格遵循 OpenClaw Channel Plugin SDK 规范：

### 入口点

- **`src/index.ts`** — 使用 `defineChannelPluginEntry` 定义完整入口
  - `plugin`: 声明式 Channel Plugin 对象
  - `registerFull(api)`: 运行时注册（仅 `registrationMode === "full"` 时执行）
    - 解析账号配置
    - 创建并启动 `InfinSoulChannelProvider`
    - 绑定入站消息回调 → OpenClaw 消息总线
    - 注册生命周期清理

- **`src/setup-entry.ts`** — 使用 `defineSetupPluginEntry` 定义轻量设置入口
  - 供 OpenClaw 在渠道禁用/未配置/延迟加载时使用
  - 不启动 Provider、不建立网络连接

### Channel Plugin

- **`src/channel.ts`** — 使用 `createChatChannelPlugin<ResolvedAccount>` 声明式构建
  - `createChannelPluginBase({ id, setup })`: 账号解析与检查
  - `resolveAccount(cfg, accountId)`: 从 `cfg.channels["infinsoul"]` 读取配置
  - `inspectAccount(cfg, accountId)`: 检查配置状态（不暴露密钥）
  - `security.dm`: `"open"` 策略（InfinSoul 为 1:1 会话）
  - `threading`: `"none"` 模式（无原生线程）
  - `outbound.attachedResults.sendText`: 文本/Markdown 出站
  - `outbound.base.sendMedia`: 媒体出站（图片/文件/语音）

### 清单文件

- **`openclaw.plugin.json`** — OpenClaw 在加载插件代码前读取
  - `id`: `"infinsoul"`
  - `kind`: `"channel"`
  - `channels`: `["infinsoul"]`
  - `channelConfigs.infinsoul.schema`: 配置 JSON Schema
  - `channelConfigs.infinsoul.uiHints`: 配置 UI 提示

## 安装

> 自 v2.1.0-beta 起，Provider 逻辑已内联到 `src/internal/`，不再依赖外部 `@infinsoul/channel` 包。

1. 安装本插件：
   ```bash
   npm install ./infinsoul-openclaw-channel-2.2.0-beta.tgz
   ```

2. 在 OpenClaw 中安装插件：
   ```bash
   openclaw plugins install @infinsoul/openclaw-channel
   ```

## 配置

在 OpenClaw 配置文件中添加（注意使用对象格式，不是数组）：

```json
{
  "session": {
    "dmScope": "main"
  },
  "channels": {
    "infinsoul": {
      "serverUrl": "https://dev.infinsoul.com",
      "agentId": "your-agent-id",
      "apiKey": "your-api-key",
      "rejectUnauthorized": false,
      "autoMarkRead": true,
      "logLevel": "info"
    }
  }
}
```

> ⚠️ **重要**：`session.dmScope` 必须设为 `"main"`，否则 InfinSoul 消息不会进入 main session，
> Web UI 上将看不到 App 的对话。OpenClaw 新手向导（`openclaw onboard`）可能将此值设为
> `"per-channel-peer"`，安装插件后请检查确认。

## 配置项说明

| 配置项 | 类型 | 必填 | 默认值 | 说明 |
|--------|------|------|--------|------|
| `serverUrl` | string | 是 | - | InfinSoul 服务器地址，格式：`https://hostname:port` |
| `agentId` | string | 是 | - | GUID 格式的 Agent 标识 |
| `apiKey` | string | 是 | - | 格式：`clk_` + 48 位十六进制字符串 |
| `rejectUnauthorized` | boolean | 否 | `true` | 是否验证 TLS 证书。生产环境必须为 `true` |
| `autoMarkRead` | boolean | 否 | `true` | 收到用户消息后是否自动标记为已读 |
| `logLevel` | string | 否 | `"info"` | 日志级别：`debug`、`info`、`warn`、`error` |

## 消息流程

- **入站**：InfinSoul App → 服务端 → `InfinSoulChannelProvider.onMessage` → `api.runtime.channel.recordAndDispatch` → OpenClaw → AI 处理
- **出站**：AI 生成回复 → `outbound.sendText` / `outbound.sendMedia` → `provider.sendReply` / `provider.sendMedia` → InfinSoul 服务端 → App

## 与旧版的差异

| 方面 | 旧版 | 新版（SDK 规范） |
|------|------|-----------------|
| 入口模式 | 自定义 `activate/deactivate` | `defineChannelPluginEntry` + `registerFull` |
| Plugin 构建 | `createChatChannelPlugin({activate})` | `createChatChannelPlugin` + `createChannelPluginBase` |
| 账号解析 | 无 | `resolveAccount` + `inspectAccount` |
| 设置入口 | 无 | `defineSetupPluginEntry` |
| 清单文件 | 无 | `openclaw.plugin.json` |
| package.json | `"channel": true` | `extensions` + `setupEntry` + `channel` 对象 |
| 配置格式 | `channels: [{type: "infinsoul"}]` | `channels: {infinsoul: {...}}` |
| 入站派发 | `ctx.emit('message')` | `api.runtime.channel.recordAndDispatch` |
| 出站模式 | `ctx.on('sendMessage')` | `outbound.sendText` / `outbound.sendMedia` |
| 生命周期 | `deactivate()` | `api.registerRuntimeLifecycle` |
