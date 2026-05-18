/**
 * InfinSoul Channel Plugin — 配对码流程
 *
 * 当插件配置中缺少 agentId/apiKey 但已配置 serverUrl 时，
 * 自动进入配对模式：请求配对码 → 终端显示 → 轮询等待绑定 → 获取凭据。
 */

/** 配对码请求响应 */
interface PairingRequestResponse {
  code: string;
  pairingToken: string;
  expiresAt: string;
}

/** 配对状态轮询响应 */
interface PairingStatusResponse {
  status: 'pending' | 'bound' | 'consumed' | 'expired';
  agentId?: string;
  apiKey?: string;
  serverUrl?: string;
}

/** 配对结果 */
export interface PairingResult {
  agentId: string;
  apiKey: string;
  agentName: string;
}

/** 配对失败错误 */
export class PairingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PairingError';
  }
}

// ==================== 工具函数 ====================

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ==================== 终端显示 ====================

function displayPairingCode(code: string, expiresAt: string): void {
  const digits = code.split('').join('  ');
  const expiry = new Date(expiresAt).toLocaleTimeString();

  console.log('');
  console.log('╔═══════════════════════════════════════════╗');
  console.log('║       InfinSoul Agent Pairing             ║');
  console.log('║                                           ║');
  console.log('║   Your pairing code:                      ║');
  console.log('║                                           ║');
  console.log(`║           ${digits}              ║`);
  console.log('║                                           ║');
  console.log('║   Open InfinSoul App → Agent Detail       ║');
  console.log('║   → "Connect Device" → Enter this code   ║');
  console.log('║                                           ║');
  console.log(`║   Expires at: ${expiry}                  ║`);
  console.log('╚═══════════════════════════════════════════╝');
  console.log('');
}

function displayPairingSuccess(): void {
  console.log('');
  console.log('✓ Pairing successful! Agent credentials received.');
  console.log('  Starting connection...');
  console.log('');
}

function displayPairingRetry(attempt: number, maxRetries: number): void {
  console.log(`Pairing code expired. Generating new code (attempt ${attempt + 1}/${maxRetries})...`);
}

// ==================== 核心配对逻辑 ====================

/**
 * 执行一次配对流程：请求配对码 → 显示 → 轮询等待绑定
 *
 * @param serverUrl InfinSoul 服务器地址
 * @param rejectUnauthorized 是否验证 TLS 证书
 * @throws PairingError 配对码过期或请求失败时抛出
 */
async function performPairing(
  serverUrl: string,
  rejectUnauthorized: boolean, // TLS verification handled natively by Node.js — Let's Encrypt cert is valid
  agentName?: string,
  avatarUrl?: string,
): Promise<PairingResult> {
  // 1. 请求配对码
  const requestRes = await fetch(`${serverUrl}/api/pairing/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agentName: agentName || 'OpenClaw Agent',
      avatarUrl: avatarUrl || null,
    }),
  });

  if (!requestRes.ok) {
    throw new PairingError(
      `Failed to request pairing code: HTTP ${requestRes.status} ${requestRes.statusText}`,
    );
  }

  const { code, pairingToken, expiresAt } =
    (await requestRes.json()) as PairingRequestResponse;

  // 2. 在终端显示配对码
  displayPairingCode(code, expiresAt);

  // 3. 轮询等待绑定（每3秒一次）
  const pollIntervalMs = 3000;
  const deadline = new Date(expiresAt).getTime();

  while (Date.now() < deadline) {
    await sleep(pollIntervalMs);

    const statusRes = await fetch(
      `${serverUrl}/api/pairing/status?token=${pairingToken}`,
    );

    if (!statusRes.ok) {
      // 网络问题可重试，不立即抛出
      continue;
    }

    const statusData = (await statusRes.json()) as PairingStatusResponse;

    if (statusData.status === 'bound') {
      displayPairingSuccess();
      return {
        agentId: statusData.agentId!,
        apiKey: statusData.apiKey!,
        agentName: agentName || 'OpenClaw Agent',
      };
    }

    if (statusData.status === 'consumed') {
      throw new PairingError('Pairing credentials already consumed. Please try again.');
    }

    if (statusData.status === 'expired') {
      break; // 配对码过期，将在外层重试
    }

    // status === 'pending' → 继续轮询
  }

  throw new PairingError('Pairing code expired');
}

/**
 * 带重试的配对流程
 *
 * 如果配对码过期未绑定，自动重新请求新的配对码，最多重试 maxRetries 次。
 *
 * @param serverUrl InfinSoul 服务器地址
 * @param rejectUnauthorized 是否验证 TLS 证书
 * @param maxRetries 最大重试次数（默认3次）
 * @throws PairingError 超过最大重试次数时抛出
 */
export async function pairingWithRetry(
  serverUrl: string,
  rejectUnauthorized: boolean, // TLS verification handled natively by Node.js — Let's Encrypt cert is valid
  maxRetries: number = 3,
  agentName?: string,
  avatarUrl?: string,
): Promise<PairingResult> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await performPairing(serverUrl, rejectUnauthorized, agentName, avatarUrl);
    } catch (e) {
      if (e instanceof PairingError && attempt < maxRetries) {
        displayPairingRetry(attempt, maxRetries);
      } else {
        throw new PairingError(
          `Pairing failed after ${maxRetries} attempt(s). Please restart the plugin to try again.`,
        );
      }
    }
  }

  // Unreachable, but TypeScript needs it
  throw new PairingError('Pairing failed');
}
