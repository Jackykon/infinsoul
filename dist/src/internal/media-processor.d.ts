/** 图片 base64 阈值：4MB 以内才转 data URL */
export declare const IMAGE_BASE64_MAX: number;
interface DownloadResult {
    data: Uint8Array;
    mime: string;
    size: number;
}
/**
 * 下载媒体文件到内存
 */
export declare function downloadMediaAsBuffer(url: string, apiKey: string): Promise<DownloadResult>;
/**
 * 判断图片是否可以转为 base64 data URL（不超过阈值）
 * 返回 data URL 字符串，超过阈值返回 null
 */
export declare function imageToBase64DataUrl(data: Uint8Array, mime: string): string | null;
/**
 * 保存文件到 workspace/InfinSoul/downloads/，返回相对路径
 */
export declare function saveToWorkspace(data: Uint8Array, mime: string, workspaceDir: string): Promise<string>;
/**
 * MIME 类型转扩展名
 */
export declare function mimeToExt(mime: string): string;
export {};
