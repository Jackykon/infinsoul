/**
 * InfinSoul Channel Plugin — 内联类型定义
 * 从 @infinsoul/channel 提取，无外部依赖
 */

/** 消息内容类型，与 InfinSoul API 严格对齐 */
export enum ContentType {
  Text     = 0,
  Markdown = 1,
  Image    = 2,
  File     = 3,
  Voice    = 4,
  /** Agent 工具调用通知（content 为 tool_name 英文标识符，App 端负责本地化展示） */
  ToolCall = 5,
}

/** 发送消息的负载 */
export interface SendPayload {
  /** 消息内容文本；发送媒体时可为空字符串 */
  content: string;
  /** 消息类型 */
  contentType: ContentType;
  /** 媒体文件访问地址（Image/File/Voice 时必填） */
  mediaUrl?: string;
  /** 媒体文件大小（字节） */
  mediaBytes?: number;
  /** 媒体文件 MIME 类型，如 "image/jpeg" */
  mediaMime?: string;
  /** 媒体文件原始名称，如 "报告.pdf" */
  mediaFileName?: string;
}

/** 发送消息的返回结果 */
export interface SendResult {
  /** 服务端分配的消息 ID（GUID） */
  messageId: string;
  /** 消息发送时间（ISO 8601） */
  timestamp: string;
  /** 发送失败时的错误描述 */
  error?: string;
}

/** 来自 InfinSoul 的入站消息 */
export interface IncomingPayload {
  messageId: string;
  agentId: string;
  /** 发送者类型：0=用户, 1=Agent */
  senderType: number;
  content: string;
  contentType: ContentType;
  /** 消息发送时间（ISO 8601） */
  sentAt: string;
  mediaUrl?: string;
  mediaBytes?: number;
  mediaMime?: string;
  /** 媒体文件原始名称（由 Server 注入） */
  mediaFileName?: string;
  /** 是否已送达 */
  isDelivered: boolean;
  /** 是否已读 */
  isRead: boolean;
  /** 是否已撤回（补捡时用于过滤） */
  isRecalled: boolean;
  /** 已读时间（ISO 8601） */
  readAt?: string;
  /** 最后编辑时间（ISO 8601） */
  editedAt?: string;
  /**
   * 发送者显示名称（P7 新增，由 InfinSoul Server 注入）。
   * 当 Server 支持时，此字段包含 App 用户的真实名称（如 "小风"）。
   * Plugin 侧 SenderName fallback 链：senderDisplayName → senderLabel → agentName → agentId
   */
  senderDisplayName?: string;
}

/** 消息编辑事件负载 */
export interface EditPayload {
  messageId: string;
  /** 所属 Agent ID（Transport 层自动注入） */
  agentId: string;
  content: string;
  contentType: ContentType;
  /** 编辑时间（ISO 8601） */
  editedAt: string;
}

/** 消息撤回事件负载 */
export interface RecallPayload {
  messageId: string;
  /** 所属 Agent ID（Transport 层自动注入） */
  agentId: string;
}

/** 对话历史查询结果 */
export interface HistoryResult {
  /** 按时间倒序排列（最新消息在前） */
  messages: IncomingPayload[];
  /** 是否还有更多历史记录 */
  hasMore: boolean;
}

/** 媒体上传结果 */
export interface MediaUploadResult {
  /** 媒体文件访问地址 */
  mediaUrl: string;
  /** 文件大小（字节） */
  mediaBytes: number;
  /** MIME 类型 */
  mediaMime: string;
  /** 原始文件名 */
  mediaFileName: string;
}

/** 传输层错误 */
export interface TransportError {
  /** 错误类别 */
  type: 'connection' | 'send' | 'upload' | 'unknown';
  /** 人类可读的错误描述 */
  message: string;
  /** REST 模式下的 HTTP 状态码 */
  statusCode?: number;
  /** 原始错误对象（用于调试） */
  originalError?: unknown;
}

/** 服务端消息响应结构（camelCase JSON），REST 和 SignalR 传输层共用 */
export interface MessageResponse {
  id: string;
  agentId: string;
  senderType: number;
  content: string;
  sentAt: string;
  isDelivered: boolean;
  isRead: boolean;
  readAt: string | null;
  contentType: number;
  isRecalled: boolean;
  editedAt: string | null;
  mediaUrl: string | null;
  mediaBytes: number | null;
  mediaMime: string | null;
  /** 媒体文件原始名称 */
  mediaFileName?: string | null;
  /** P7 新增：App 用户真实显示名称（Server 支持时注入） */
  senderDisplayName?: string | null;
}

/** 服务端历史消息分页响应 */
export interface MessagesPageResponse {
  messages: MessageResponse[];
  hasMore: boolean;
}

/** Agent Profile 更新请求体 */
export interface AgentProfileUpdate {
  /** Agent 显示名称 */
  name?: string;
  /** 头像 URL（向后兼容，服务端优先使用 avatarBase64） */
  avatarUrl?: string | null;
  /** 头像 Base64 编码（纯 base64 字符串或含 data:image 前缀均可） */
  avatarBase64?: string;
}

/** 根据文件扩展名推断 MIME type */
export function inferMimeType(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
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
