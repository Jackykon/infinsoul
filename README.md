# @infinsoul/openclaw-channel

> **版本**: 4.3.1-beta | **OpenClaw 最低适配**: >=2026.6.0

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

## 前置条件

### 安装 InfinSoul Android 客户端

插件需要配合 InfinSoul 手机 App 使用。请先在 Android 手机上安装客户端：

1. 访问 **[www.infinsoul.com](https://www.infinsoul.com)** 下载 APK
2. 安装到 Android 手机，注册账号并登录
3. 也可扫描官网首页二维码直接下载

> iOS 客户端正在开发中，敬请期待。Windows 桌面端也可在官网下载。

---

## 安装

### 方式一：AI 代理自动安装（推荐，零命令行）

不会命令行？让 AI 帮你搞定一切。复制下面这句话，发给你的 AI 代理（OpenClaw / Codex / Claude Code 均可）：

> 请打开 https://www.infinsoul.com/agent/install-guide.md 这个网址，按照里面的步骤，帮我把 InfinSoul 通道插件装到我的 OpenClaw 上。

AI 代理将自动完成下载、安装、配置全流程，最后告诉你一个 **6 位配对码**。你只需在手机 App 输入这 6 位数即可完成绑定。

> 🛡 **安全可控**：代理操作前会弹出审批窗口，你点同意才执行，全程透明。

### 方式二：ClawHub 一键安装

```bash
openclaw plugins install clawhub:infinsoul
```

在 ClawHub 市场搜索 `infinsoul` 即可找到本插件。

### 方式三：官网手动下载

访问 **[www.infinsoul.com](https://www.infinsoul.com)** → 下载插件卡片 → 获取最新版 `.tgz`。

### 方式四：本地 tgz 安装

> 自 v2.1.0-beta 起，Provider 逻辑已内联到 `src/internal/`，不再依赖外部 `@infinsoul/channel` 包。

```bash
npm install ./infinsoul-openclaw-channel-4.3.1-beta.tgz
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
      "serverUrl": "https://www.infinsoul.com",
      "agentId": "your-agent-id",
      "apiKey": "your-api-key",
      "rejectUnauthorized": true,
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

## 功能截图

| 主会话同步 | 移动端 Agent 列表 |
|:---:|:---:|
| ![主会话同步](images/main-session-sync.png) | ![移动端 Agent 列表](images/mobile-agent-list.png) |

| 配对界面 | Windows Agent 列表 |
|:---:|:---:|
| ![配对界面](images/pairing-screen.png) | ![Windows Agent 列表](images/windows-agent-list.png) |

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
