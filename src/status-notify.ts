/**
 * InfinSoul Channel Plugin — Agent 状态通知
 *
 * 通知 InfinSoul Server Agent 的处理状态变化（开始/完成/错误），
 * Server 收到后通过 SignalR 推送给 App 端。
 *
 * 设计原则：
 * - 含指数退避重试（最多 2 次），提高网络抖动下的送达率
 * - 静默失败，不阻塞消息流
 * - 使用与现有代码一致的 X-Api-Key 认证头和全局 fetch
 */

// ==================== 类型定义 ====================

/** 状态通知请求体，与 Server 端 AgentStatusRequest 对齐 */
export interface AgentStatusNotifyBody {
  /** 状态值：processing_started / processing_completed / error */
  status: string;
  /** 会话标识（对应 Server 端的 ConversationId） */
  conversationId: string;
  /** 运行标识，用于匹配开始和完成通知 */
  runId: string;
  /** Unix 时间戳（毫秒） */
  timestamp: number;
}

// ==================== 核心函数 ====================

/**
 * 通知 InfinSoul Server Agent 状态变化
 *
 * 含 2 次指数退避重试（500ms → 1s），静默失败不阻塞消息流。
 * 认证使用 X-Api-Key 头，与现有 profile override 等调用一致。
 *
 * @param serverUrl InfinSoul Server 地址（如 https://dev.infinsoul.com）
 * @param apiKey API Key（clk_ + 48 hex chars）
 * @param agentId Agent UUID
 * @param body 状态通知请求体
 * @param logger 可选日志器
 */
export async function notifyAgentStatus(
  serverUrl: string,
  apiKey: string,
  agentId: string,
  body: AgentStatusNotifyBody,
  logger?: { info?: (m: string) => void; warn?: (m: string) => void; error?: (m: string) => void },
): Promise<void> {
  const maxRetries = 2;
  const url = `${serverUrl}/api/agents/${agentId}/status`;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': apiKey,
        },
        body: JSON.stringify(body),
      });

      if (resp.ok) {
        logger?.info?.(`InfinSoul status notify OK: status=${body.status}, runId=${body.runId}`);
        return;
      }

      throw new Error(`HTTP ${resp.status}`);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (attempt < maxRetries) {
        const delayMs = 500 * Math.pow(2, attempt);
        logger?.warn?.(`InfinSoul status notify attempt ${attempt + 1} failed (${errMsg}), retrying in ${delayMs}ms...`);
        await new Promise<void>(r => setTimeout(r, delayMs));
      } else {
        // 重试耗尽 → 静默降级，不抛出错误
        logger?.warn?.(`InfinSoul status notify failed after ${maxRetries + 1} attempts: ${errMsg} — degrading silently`);
      }
    }
  }
}
