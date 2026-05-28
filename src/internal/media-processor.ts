import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';

/** 图片 base64 阈值：4MB 以内才转 data URL */
export const IMAGE_BASE64_MAX = 4 * 1024 * 1024;

interface DownloadResult {
  data: Uint8Array;
  mime: string;
  size: number;
}

/**
 * 下载媒体文件到内存
 */
export async function downloadMediaAsBuffer(url: string, apiKey: string): Promise<DownloadResult> {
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
export function imageToBase64DataUrl(data: Uint8Array, mime: string): string | null {
  if (data.byteLength > IMAGE_BASE64_MAX) {
    return null; // 超过 4MB，调用方应走 MEDIA: 路径
  }
  const b64 = Buffer.from(data).toString('base64');
  return `data:${mime};base64,${b64}`;
}

/**
 * 保存文件到 workspace/InfinSoul/downloads/，返回相对路径
 */
export async function saveToWorkspace(
  data: Uint8Array,
  mime: string,
  workspaceDir: string
): Promise<string> {
  const ext = mimeToExt(mime);
  const fileName = `${randomUUID()}${ext}`;
  const relativePath = `InfinSoul/downloads/${fileName}`;
  const fullPath = join(workspaceDir, relativePath);

  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, data);

  return relativePath;
}

/**
 * MIME 类型转扩展名
 */
export function mimeToExt(mime: string): string {
  const map: Record<string, string> = {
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
  if (map[mime]) return map[mime];
  // 子类型匹配（例如 image/jpeg; charset=... 只取前段）
  const baseMime = mime.split(';')[0].trim();
  if (map[baseMime]) return map[baseMime];
  // 兜底
  return '.bin';
}
