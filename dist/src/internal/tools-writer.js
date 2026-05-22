/**
 * InfinSoul Channel Plugin — TOOLS.md 自动写入模块
 *
 * 在插件首次连接成功时，将 InfinSoul 上传能力说明追加到
 * ~/.openclaw/workspace/TOOLS.md，使 AI Agent 即使未通过 install.sh
 * 安装也能获知文件上传 API 的使用方法。
 *
 * 幂等保证：以 `## InfinSoul Channel Plugin` 为标识，
 * 若 TOOLS.md 中已包含该标题则跳过写入。
 * 与 install.sh 中的同一逻辑保持一致。
 */
import { readFile, appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
/** TOOLS.md 中 InfinSoul 段落的标识标题，也用于幂等检查 */
const INFINSOUL_TOOLS_HEADER = '## InfinSoul Channel Plugin';
/**
 * 将 InfinSoul 上传能力说明写入 TOOLS.md（若尚未写入）。
 *
 * @param serverUrl 实际的服务器地址，用于替换模板中的占位符
 * @param logger    可选的日志接口，与 Provider 的 log 方法兼容
 */
export async function ensureToolsMd(serverUrl, logger) {
    try {
        const toolsPath = join(homedir(), '.openclaw', 'workspace', 'TOOLS.md');
        // 1. 读取现有内容（文件可能不存在）
        let existing = '';
        try {
            existing = await readFile(toolsPath, 'utf8');
        }
        catch {
            // 文件不存在，正常情况
        }
        // 2. 幂等检查：已包含 InfinSoul 段落则跳过
        if (existing.includes(INFINSOUL_TOOLS_HEADER)) {
            logger?.info?.('[InfinSoul] TOOLS.md 已包含 InfinSoul 说明，跳过写入');
            return;
        }
        // 3. 确保目录存在
        await mkdir(dirname(toolsPath), { recursive: true });
        // 4. 构造段落内容（与 install.sh 模板一致，占位符替换为实际 serverUrl）
        const section = buildToolsSection(serverUrl);
        // 5. 追加写入
        await appendFile(toolsPath, section, 'utf8');
        logger?.info?.('[InfinSoul] 已写入工具说明到 TOOLS.md');
    }
    catch (err) {
        // 写入失败不应阻塞插件运行
        logger?.warn?.(`[InfinSoul] TOOLS.md 写入失败: ${err instanceof Error ? err.message : String(err)}`);
    }
}
/**
 * 构建 InfinSoul 工具说明段落。
 *
 * 模板内容与 install.sh 中 TOOLS.md 部分保持一致，
 * 仅将 `SERVER_URL_PLACEHOLDER` 替换为实际的 serverUrl。
 */
function buildToolsSection(serverUrl) {
    // 模板中的占位符，与 install.sh 的 SERVER_URL_PLACEHOLDER 一致
    const template = `

---

## InfinSoul Channel Plugin — 发送文件到手机 App

安装 InfinSoul 插件后，AI Agent 可通过 InfinSoul Server 的 REST API 上传文件并发送给用户的手机 App。

### 服务器信息

| 项目 | 值 |
|------|-----|
| Server URL | \`${serverUrl}\` |
| API Key | 见 \`openclaw.json\` → \`channels.infinsoul.apiKey\` |
| Agent ID | 见 \`openclaw.json\` → \`channels.infinsoul.agentId\` |

### 上传文件

\`\`\`bash
# 上传文件到 InfinSoul Server
curl -sk -X POST "${serverUrl}/api/media/upload" \\
  -H "X-Api-Key: <API_KEY>" \\
  -F "file=@/path/to/file"

# 响应示例
# { "mediaUrl": "${serverUrl}/api/media/<uuid>.png", "mediaBytes": 171658, "mediaMime": "image/png" }
\`\`\`

### 在回复中嵌入文件

拿到 \`mediaUrl\` 后，在回复中用 Markdown 语法嵌入：

| 文件类型 | 回复语法 | App 效果 |
|---------|---------|---------|
| 图片 | \`![描述](mediaUrl)\` | 直接显示图片 |
| 文档（PDF/Word/Excel） | \`[文件名](mediaUrl)\` | 点击下载或打开 |
| 语音 | \`[语音消息](mediaUrl)\` | 点击播放 |

### 示例：发送截图

\`\`\`markdown
这是当前屏幕的截图：

![截图](${serverUrl}/api/media/<uuid>.png)
\`\`\`

### 注意事项

- Server URL、API Key 和 Agent ID 在安装配对时已写入 \`openclaw.json\`
- AI Agent 应在首次启动时读取 \`openclaw.json\` 获取这些值
- 上传 API 不需要配对即可使用，只要有有效的 API Key
`;
    return template;
}
//# sourceMappingURL=tools-writer.js.map