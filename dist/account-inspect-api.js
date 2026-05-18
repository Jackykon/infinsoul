/**
 * InfinSoul Channel Plugin — Account Inspect API
 *
 * 提供只读账户检查能力，供 setup 和 status 命令使用。
 * 参照 Telegram 官方频道 account-inspect-api.ts。
 */
import { infinsoulPlugin } from "./channel-plugin-api.js";
export function inspectInfinSoulReadOnlyAccount(cfg, accountId) {
    return (infinsoulPlugin.config?.inspectAccount?.(cfg, accountId) ?? {
        enabled: false,
        configured: false,
    });
}
//# sourceMappingURL=account-inspect-api.js.map