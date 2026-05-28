import { randomUUID } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
/** 图片 base64 阈值：4MB 以内才转 data URL */
export const IMAGE_BASE64_MAX = 4 * 1024 * 1024;
/**
 * 下载媒体文件到内存
 */
export async function downloadMediaAsBuffer(url, apiKey) {
    const resp = await fetch(url, {
        headers: { 'X-Api-Key': apiKey },
    });
    if (!resp.ok) {
        throw new Error(`Media download failed: HTTP ${resp.status} ${resp.statusText}`);
    }
    const arrayBuf = await resp.arrayBuffer();
    const data = new Uint8Array(arrayBuf);
    const mime = resp.headers.get('content-type') ?? 'application/octet-stream';
    return { data, mime, size: data.byteLength };
}
/**
 * 判断图片是否可以转为 base64 data URL（不超过阈值）
 * 返回 data URL 字符串，超过阈值返回 null
 */
export function imageToBase64DataUrl(data, mime) {
    if (data.byteLength > IMAGE_BASE64_MAX) {
        return null; // 超过 4MB，调用方应走 MEDIA: 路径
    }
    const b64 = Buffer.from(data).toString('base64');
    return `data:${mime};base64,${b64}`;
}
/**
 * 保存文件到 workspace/InfinSoul/downloads/，返回相对路径
 *
 * 当提供 originalName 时，优先使用原始文件名；若文件已存在则追加序号，
 * 模拟浏览器下载相同档案的行为（report.pdf → report (1).pdf → report (2).pdf）。
 * 未提供或清洗后为空时，退回到 UUID 命名。
 */
export async function saveToWorkspace(data, mime, workspaceDir, originalName) {
    const dir = join(workspaceDir, 'InfinSoul/downloads');
    await mkdir(dir, { recursive: true });
    const ext = mimeToExt(mime);
    const safeName = sanitizeFileName(originalName);
    let fileName;
    if (safeName) {
        const stem = safeName.includes('.') ? safeName : `${safeName}${ext}`;
        fileName = stem;
        // 浏览器式去重：若已有同名文件，追加 (1), (2), ...
        let counter = 1;
        while (await fileExists(join(dir, fileName))) {
            const dotIdx = stem.lastIndexOf('.');
            if (dotIdx > 0) {
                fileName = `${stem.slice(0, dotIdx)} (${counter})${stem.slice(dotIdx)}`;
            }
            else {
                fileName = `${stem} (${counter})`;
            }
            counter++;
        }
    }
    else {
        fileName = `${randomUUID()}${ext}`;
    }
    const relativePath = `InfinSoul/downloads/${fileName}`;
    const fullPath = join(workspaceDir, relativePath);
    await writeFile(fullPath, data);
    return relativePath;
}
/** 清洗原始文件名：移除路径分隔符 / 控制字符 / null 字节 */
function sanitizeFileName(name) {
    if (!name)
        return undefined;
    let sanitized = name
        .replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '_')
        .replace(/^\.+/, '')
        .trim();
    if (sanitized.length > 200) {
        sanitized = sanitized.slice(0, 200);
    }
    return sanitized || undefined;
}
async function fileExists(filePath) {
    try {
        await access(filePath);
        return true;
    }
    catch {
        return false;
    }
}
/**
 * MIME 类型转扩展名
 */
export function mimeToExt(mime) {
    const map = {
        'image/jpeg': '.jpg',
        'image/png': '.png',
        'image/gif': '.gif',
        'image/webp': '.webp',
        'image/bmp': '.bmp',
        'image/svg+xml': '.svg',
        'audio/mpeg': '.mp3',
        'audio/mp4': '.m4a',
        'audio/wav': '.wav',
        'audio/ogg': '.ogg',
        'audio/aac': '.aac',
        'video/mp4': '.mp4',
        'application/pdf': '.pdf',
        'application/zip': '.zip',
        'application/x-rar-compressed': '.rar',
        'application/msword': '.doc',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
        'application/vnd.ms-excel': '.xls',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
        'text/plain': '.txt',
    };
    // 精确匹配
    if (map[mime])
        return map[mime];
    // 子类型匹配（例如 image/jpeg; charset=... 只取前段）
    const baseMime = mime.split(';')[0].trim();
    if (map[baseMime])
        return map[baseMime];
    // 兜底
    return '.bin';
}
//# sourceMappingURL=media-processor.js.map