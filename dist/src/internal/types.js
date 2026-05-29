/**
 * InfinSoul Channel Plugin — 内联类型定义
 * 从 @infinsoul/channel 提取，无外部依赖
 */
/** 消息内容类型，与 InfinSoul API 严格对齐 */
export var ContentType;
(function (ContentType) {
    ContentType[ContentType["Text"] = 0] = "Text";
    ContentType[ContentType["Markdown"] = 1] = "Markdown";
    ContentType[ContentType["Image"] = 2] = "Image";
    ContentType[ContentType["File"] = 3] = "File";
    ContentType[ContentType["Voice"] = 4] = "Voice";
    /** Agent 工具调用通知（content 为 tool_name 英文标识符，App 端负责本地化展示） */
    ContentType[ContentType["ToolCall"] = 5] = "ToolCall";
})(ContentType || (ContentType = {}));
/** 根据文件扩展名推断 MIME type */
export function inferMimeType(fileName) {
    const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
    const map = {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
        bmp: 'image/bmp',
        svg: 'image/svg+xml',
        pdf: 'application/pdf',
        txt: 'text/plain',
        md: 'text/markdown',
        json: 'application/json',
        doc: 'application/msword',
        docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        xls: 'application/vnd.ms-excel',
        xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        ppt: 'application/vnd.ms-powerpoint',
        pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        csv: 'text/csv',
        zip: 'application/zip',
        rar: 'application/x-rar-compressed',
        '7z': 'application/x-7z-compressed',
        tar: 'application/x-tar',
        gz: 'application/gzip',
        mp3: 'audio/mpeg',
        wav: 'audio/wav',
        m4a: 'audio/x-m4a',
        ogg: 'audio/ogg',
        aac: 'audio/aac',
        flac: 'audio/flac',
        mp4: 'video/mp4',
        mov: 'video/quicktime',
        avi: 'video/x-msvideo',
        mkv: 'video/x-matroska',
        webm: 'video/webm',
        apk: 'application/vnd.android.package-archive',
        log: 'text/x-log',
    };
    return map[ext] ?? 'application/octet-stream';
}
//# sourceMappingURL=types.js.map