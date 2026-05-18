/**
 * InfinSoul Channel Plugin — Secret Contract API
 *
 * 声明密钥目标，供 OpenClaw 密钥管理系统识别和审计。
 * 参照 Telegram 官方频道 secret-contract.ts 简化为单账户模型。
 */
export declare const secretTargetRegistryEntries: {
    id: string;
    targetType: string;
    configFile: string;
    pathPattern: string;
    secretShape: "secret_input";
    expectedResolvedValue: "string";
    includeInPlan: boolean;
    includeInConfigure: boolean;
    includeInAudit: boolean;
}[];
export declare function collectRuntimeConfigAssignments(_params: {
    config: {
        channels?: Record<string, unknown>;
    };
    defaults?: unknown;
    context: unknown;
}): void;
export declare const channelSecrets: {
    secretTargetRegistryEntries: {
        id: string;
        targetType: string;
        configFile: string;
        pathPattern: string;
        secretShape: "secret_input";
        expectedResolvedValue: "string";
        includeInPlan: boolean;
        includeInConfigure: boolean;
        includeInAudit: boolean;
    }[];
    collectRuntimeConfigAssignments: typeof collectRuntimeConfigAssignments;
};
