/**
 * InfinSoul Channel Plugin — TOOLS.md 自动写入模块
 *
 * 在插件启动时检查 ~/.openclaw/workspace/TOOLS.md，确保 InfinSoul 说明段落
 * 存在且为最新版本。通过版本标记实现升级时自动覆盖旧模板。
 *
 * 版本追踪：TOOLS.md 段末尾嵌入 `<!-- INFINSOUL_TOOLS_VERSION:N -->`，
 * 与当前 TOOLS_TEMPLATE_VERSION 比对，不一致则删除旧段重新写入。
 * 与 install.sh 中的同一逻辑保持一致。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
/** TOOLS.md 中 InfinSoul 段落的标识标题 */
const INFINSOUL_TOOLS_HEADER = '## InfinSoul Channel Plugin';
/** 当前 TOOLS.md 模板版本号。模板内容变更时必须递增，以触发升级覆盖。 */
const TOOLS_TEMPLATE_VERSION = 2;
/** 嵌入 TOOLS.md 段末尾的版本标记，用于升级检测 */
const TOOLS_VERSION_MARKER = `<!-- INFINSOUL_TOOLS_VERSION:${TOOLS_TEMPLATE_VERSION} -->`;
/** 匹配 InfinSoul 段落的正则（从标题行到版本标记结束），用于删除旧段 */
const INFINSOUL_SECTION_RE = /\n*---\n+## InfinSoul Channel Plugin[\s\S]*?<!-- INFINSOUL_TOOLS_VERSION:\d+ -->/;
/** 匹配无版本标记的旧格式 InfinSoul 段落（向前兼容） */
const INFINSOUL_OLD_SECTION_RE = new RegExp('\\n*---\\n+## InfinSoul Channel Plugin[\\s\\S]*?(?=\\n---\\n\\n## |\\n*$)');
/**
 * 确保 InfinSoul 工具说明在 TOOLS.md 中存在且为最新版本。
 *
 * 升级逻辑：
 *   1. 无 InfinSoul 段落 → 直接追加
 *   2. 有段落且版本标记匹配 → 跳过（幂等）
 *   3. 有段落但版本标记不匹配或无标记 → 删除旧段，写入新段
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
        // 2. 版本检查：已存在 InfinSoul 段落？
        if (existing.includes(INFINSOUL_TOOLS_HEADER)) {
            if (existing.includes(TOOLS_VERSION_MARKER)) {
                // 版本标记匹配 → 已是最新，跳过
                logger?.info?.(`[InfinSoul] TOOLS.md 已包含最新版本说明 (v${TOOLS_TEMPLATE_VERSION})，跳过`);
                return;
            }
            // 旧版本或无版本标记 → 删除旧段，准备重新写入
            logger?.info?.('[InfinSoul] TOOLS.md 版本过期，更新到最新模板');
            // 先删除带版本标记的旧版，再删除无标记的旧版（向前兼容）
            existing = existing.replace(INFINSOUL_SECTION_RE, '');
            existing = existing.replace(INFINSOUL_OLD_SECTION_RE, '');
            existing = existing.trimEnd();
        }
        // 3. 确保目录存在
        await mkdir(dirname(toolsPath), { recursive: true });
        // 4. 构造段落内容（末尾嵌入版本标记）
        const section = buildToolsSection(serverUrl);
        // 5. 写入文件（覆盖模式：删除旧段后重新写入整个文件）
        const content = existing ? existing + '\n' + section : section.trimStart();
        await writeFile(toolsPath, content, 'utf8');
        logger?.info?.(`[InfinSoul] 已写入工具说明到 TOOLS.md (v${TOOLS_TEMPLATE_VERSION})`);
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
 * 末尾嵌入版本标记 <!-- INFINSOUL_TOOLS_VERSION:N --> 用于升级检测。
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
- 支持的格式：图片（png/jpg/gif/webp）、文档（pdf/docx/xlsx/pptx/md/txt）、压缩包（zip）、音频（mp3/wav/ogg）
- **单条文本回复请控制在 30KB 以内**（约 1 万汉字 / 3 万 ASCII 字符）。实时通道（SignalR）单消息上限 32KB，超长内容请先写入文件，再通过上面的 Markdown 文件链接方式发送，插件会自动改走 REST 上传通道
- **发送文件一律使用 \`[文件名](绝对路径)\` Markdown 链接，严禁使用 \`MEDIA:\` 前缀**。\`MEDIA:\` 前缀会经过 OpenClaw 沙箱暂存管线，任何非图片文件超过 5MB 都会被拦截且无提示。Markdown 链接由插件直接读取文件并走 REST 上传，支持最高 50MB，大小文件通用

${TOOLS_VERSION_MARKER}
`;
    return template;
}
//# sourceMappingURL=tools-writer.js.map