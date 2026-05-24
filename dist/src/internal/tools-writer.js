/**
 * InfinSoul Channel Plugin — TOOLS.md 自动写入模块
 *
 * 在插件首次连接成功时，将 InfinSoul 媒体发送说明追加到
 * ~/.openclaw/workspace/TOOLS.md，使 AI Agent 即使未通过 install.sh
 * 安装也能获知文件发送机制的使用方法。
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
 * 将 InfinSoul 媒体发送说明写入 TOOLS.md（若尚未写入）。
 *
 * @param serverUrl 实际的服务器地址，用于填充模板中的 Server URL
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
        // 4. 构造段落内容（与 install.sh 模板一致，变量 serverUrl 填入实际地址）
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
 * 指导 AI Agent 使用 OpenClaw 原生媒体出站机制（而非直接调用 REST API）
 * 将文件发送到用户手机 App。
 */
function buildToolsSection(serverUrl) {
    const template = `

---

## InfinSoul Channel Plugin — 发送文件到手机 App

安装 InfinSoul 插件后，AI Agent 可通过 OpenClaw 的原生媒体出站机制将文件发送到用户的手机 App。
**无需手动调用任何 REST API — OpenClaw 框架会自动处理上传。**

### 发送方式

在回复中直接使用 Markdown 语法引用本地文件路径：

| 文件类型 | 回复语法 | App 效果 |
|---------|---------|---------|
| 图片 | \`![描述](/absolute/path/to/image.png)\` | 直接显示图片 |
| 文档 | \`[文件名.pdf](/absolute/path/to/document.pdf)\` | 点击下载 |
| 任意文件 | \`[文件名](/absolute/path/to/file)\` | 点击下载 |

### 示例

\`\`\`markdown
这是你要求的报告：

[月度报告.md](/home/jacky/.openclaw/workspace/reports/monthly-report.md)
\`\`\`

### 重要提示

- **使用绝对路径**引用文件，确保 OpenClaw 可以读取
- 文件会自动上传到 InfinSoul Server（\`${serverUrl}\`）
- 不要尝试自行调用 upload API — 插件内部已处理认证和上传
- 支持的格式：图片（png/jpg/gif/webp）、文档（pdf/docx/xlsx/md/txt）、音频（mp3/wav/ogg）
- **单条文本回复请控制在 30KB 以内**（约 1 万汉字 / 3 万 ASCII 字符）。实时通道（SignalR）单消息上限 32KB，超长内容请先写入文件，再通过上面的 Markdown 文件链接方式发送，插件会自动改走 REST 上传通道
`;
    return template;
}
//# sourceMappingURL=tools-writer.js.map