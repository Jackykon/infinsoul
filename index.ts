/**
 * InfinSoul OpenClaw Channel Plugin — 外部插件入口
 *
 * 本文件是 InfinSoul 作为 OpenClaw 外部插件的入口点。
 * 使用 defineChannelPluginEntry（而非内置插件的 defineBundledChannelEntry），
 * 因为 InfinSoul 是通过 npm pack 打包为 tgz，由用户侧安装到 OpenClaw 的。
 *
 * 直接导入模块（而非 lazy specifier）的原因：
 * - 外部插件在运行时才被加载，不存在 bundled 阶段的代码体积问题
 * - 需要在加载时立即注册所有 API 导出（plugin / setRuntime / registerFull）
 */
import { defineChannelPluginEntry } from "openclaw/plugin-sdk/channel-core";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/channel-core";
import type { ChannelConfigSchema } from "openclaw/plugin-sdk";
import { infinsoulPlugin } from "./channel-plugin-api.js";
import { setInfinSoulRuntime, registerInfinSoulRuntime } from "./runtime-api.js";

// Explicitly reference ChannelConfigSchema so TypeScript can name the inferred
// return type of defineChannelPluginEntry when generating declaration files.
void 0 as unknown as ChannelConfigSchema;

export default defineChannelPluginEntry({
  id: "infinsoul",
  name: "InfinSoul",
  description: "InfinSoul AI Agent 消息渠道 — 将 InfinSoul 手机 App 接入 OpenClaw 主会话",
  plugin: infinsoulPlugin,
  setRuntime: setInfinSoulRuntime,
  registerFull(api: OpenClawPluginApi) {
    registerInfinSoulRuntime(api);
  },
});
