/**
 * InfinSoul Channel Plugin — Secret Contract API
 *
 * 声明密钥目标，供 OpenClaw 密钥管理系统识别和审计。
 * 参照 Telegram 官方频道 secret-contract.ts 简化为单账户模型。
 */
export const secretTargetRegistryEntries = [
    {
        id: "channels.infinsoul.apiKey",
        targetType: "channels.infinsoul.apiKey",
        configFile: "openclaw.json",
        pathPattern: "channels.infinsoul.apiKey",
        secretShape: "secret_input",
        expectedResolvedValue: "string",
        includeInPlan: true,
        includeInConfigure: true,
        includeInAudit: true,
    },
];
export function collectRuntimeConfigAssignments(_params) {
    // InfinSoul 单账户模型，无需复杂的条件收集逻辑
}
export const channelSecrets = {
    secretTargetRegistryEntries,
    collectRuntimeConfigAssignments,
};
//# sourceMappingURL=secret-contract-api.js.map