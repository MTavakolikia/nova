export type AdminRole = "USER" | "SUPER_ADMIN";

export interface AdminUser {
  id: string;
  email: string;
  username: string;
  displayName: string;
  bio: string;
  statusText: string;
  avatarFileId: string | null;
  isBot: boolean;
  role: AdminRole;
  suspendedAt: string | null;
  suspendedReason: string | null;
  emailVerified: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  activeSessions?: number;
  lastActiveAt?: string | null;
  _count?: { memberships: number; messages: number; reportsMade: number; auditLogs: number };
}

export interface AdminSession {
  id: string;
  deviceName: string;
  userAgent: string | null;
  ip: string | null;
  mfaSatisfied: boolean;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface AdminConversation {
  id: string;
  type: string;
  title: string;
  description: string;
  avatarFileId: string | null;
  createdById: string | null;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  createdBy: { id: string; username: string; displayName: string } | null;
  _count: { members: number; messages: number };
}

export interface AdminMessage {
  id: string;
  conversationId: string;
  senderId: string | null;
  seq: number;
  type: string;
  content: string;
  pinnedAt: string | null;
  scheduledFor: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  deletedForAll: boolean;
  sender: { id: string; username: string; displayName: string } | null;
  conversation: { id: string; title: string; type: string; deletedAt: string | null } | null;
}

export type ReportStatus = "OPEN" | "RESOLVED" | "DISMISSED";

export interface AdminReport {
  id: string;
  reporterId: string;
  targetType: "USER" | "MESSAGE" | "CONVERSATION";
  targetId: string;
  reason: string;
  status: ReportStatus;
  resolvedAt: string | null;
  resolvedById: string | null;
  resolutionNote: string;
  createdAt: string;
  reporter: { id: string; username: string; displayName: string; email: string } | null;
  resolvedBy: { id: string; username: string; displayName: string } | null;
  target: {
    type: string;
    exists: boolean;
    id: string;
    [key: string]: unknown;
  };
}

export interface AdminAuditLog {
  id: string;
  userId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  ip: string | null;
  userAgent: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
  user: { id: string; username: string; displayName: string; email: string } | null;
}

export interface OverviewResponse {
  generatedAt: string;
  users: { total: number; active: number; suspended: number; deleted: number; admins: number; new7d: number };
  conversations: {
    total: number;
    active: number;
    deleted: number;
    private: number;
    groups: number;
    channels: number;
    saved: number;
  };
  messages: { total: number; active: number; deleted: number; last24h: number };
  reports: { total: number; open: number; resolved: number; dismissed: number };
  ai: { requests: number; tokensIn: number; tokensOut: number; tokens: number; costEstimate: number };
  audit: { total: number; last24h: number };
  files: { total: number; bytes: number };
  sessions: { active: number };
  realtime: { connections?: number; users?: number; rooms?: number } | null;
  system: { version: string; node: string; uptimeSec: number };
}

export interface AiStatsResponse {
  days: number;
  since: string;
  totals: { requests: number; tokensIn: number; tokensOut: number; tokens: number; costEstimate: number };
  byProvider: Array<{ provider: string; requests: number; tokensIn: number; tokensOut: number; costEstimate: number }>;
  byModel: Array<{ provider: string; model: string; requests: number; tokensIn: number; tokensOut: number; costEstimate: number }>;
  byPurpose: Array<{ purpose: string; requests: number; tokensIn: number; tokensOut: number; costEstimate: number }>;
  daily: Array<{ date: string; requests: number; tokensIn: number; tokensOut: number; costEstimate: number }>;
  executions: {
    byStatus: Array<{ status: string; count: number }>;
    recent: Array<{
      id: string;
      userId: string | null;
      conversationId: string | null;
      toolName: string;
      status: string;
      durationMs: number | null;
      error: string | null;
      createdAt: string;
      user: { id: string; username: string; displayName: string } | null;
    }>;
  };
  conversations: number;
}

export interface Page<T> {
  page: number;
  limit: number;
  pages: number;
  total: number;
  items?: T[];
}
