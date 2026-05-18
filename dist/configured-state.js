/**
 * InfinSoul Channel Plugin — Configured State API
 *
 * 检查 InfinSoul 是否已配置（冷路径：setup、discovery 使用）。
 * 参照 Telegram 官方频道 configuredState 模式。
 */
export function hasInfinSoulConfiguredState(cfg) {
    const section = cfg?.channels?.infinsoul;
    return !!(section?.serverUrl && section?.agentId && section?.apiKey);
}
//# sourceMappingURL=configured-state.js.map