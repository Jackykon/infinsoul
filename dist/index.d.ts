import type { OpenClawPluginApi } from "openclaw/plugin-sdk/channel-core";
import type { ChannelConfigSchema } from "openclaw/plugin-sdk";
declare const _default: {
    id: string;
    name: string;
    description: string;
    configSchema: ChannelConfigSchema;
    register: (api: OpenClawPluginApi) => void;
    channelPlugin: import("openclaw/plugin-sdk").ChannelPlugin<import("./src/channel.js").InfinSoulResolvedAccount, unknown, unknown>;
    setChannelRuntime?: (runtime: import("openclaw/plugin-sdk").PluginRuntime) => void;
};
export default _default;
