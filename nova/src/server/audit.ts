import { prisma } from "@/server/db";
import { jsonInput } from "@/server/json";

/**
 * Structured audit logging. Security-relevant events are persisted for
 * review. NEVER log: passwords, tokens, cookies, API keys, or private
 * message content.
 */
export async function audit(
  userId: string | null,
  action: string,
  data: {
    targetType?: string;
    targetId?: string;
    ip?: string;
    userAgent?: string;
    meta?: Record<string, unknown>;
  } = {}
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        userId,
        action,
        targetType: data.targetType,
        targetId: data.targetId,
        ip: data.ip?.slice(0, 64) ?? "",
        userAgent: data.userAgent?.slice(0, 300) ?? "",
        metaJson: jsonInput(data.meta ?? {}),
      },
    });
  } catch (err) {
    // Audit logging must never break the request path; log to stdout as fallback.
    console.error(JSON.stringify({ level: "error", msg: "audit_write_failed", action, err: String(err) }));
  }
}
