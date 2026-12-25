import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/server/security/api";
import { prisma } from "@/server/db";
import { searchMessages } from "@/server/services/messages";
import { visibleAvatarMap } from "@/server/security/privacy";

const querySchema = z.object({
  q: z.string().max(200).optional(),
  conversationId: z.string().cuid().optional(),
  senderId: z.string().cuid().optional(),
  type: z.string().max(20).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  scope: z.enum(["messages", "users"]).optional(),
});

/**
 * GET /api/search — global search (messages + users).
 * Message search is implicitly scoped to conversations the caller belongs to.
 */
export const GET = withApi(
  async ({ auth, req }) => {
    const url = new URL(req.url);
    const query = querySchema.parse(Object.fromEntries(url.searchParams.entries()));
    const q = (query.q ?? "").trim();
    if (q.length === 0) return NextResponse.json({ messages: [], users: [] });

    const [messages, rawUsers] = await Promise.all([
      query.scope === "users" ? Promise.resolve([]) : searchMessages(auth!.userId, q, {
        conversationId: query.conversationId,
        senderId: query.senderId,
        type: query.type,
        from: query.from,
        to: query.to,
      }),
      query.scope === "messages" ? Promise.resolve([]) : prisma.user.findMany({
        where: {
          deletedAt: null,
          OR: [
            { username: { contains: q.slice(0, 60), mode: "insensitive" } },
            { displayName: { contains: q.slice(0, 60), mode: "insensitive" } },
          ],
        },
        select: {
          id: true, username: true, displayName: true, avatarFileId: true,
          statusText: true, privacyJson: true,
        },
        take: 10,
      }),
    ]);
    const avatarMap = await visibleAvatarMap(auth!.userId, rawUsers);
    const users = rawUsers.map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      avatarFileId: avatarMap.get(u.id) ?? null,
      statusText: u.statusText,
    }));
    return NextResponse.json({ messages, users });
  },
  { auth: true, rateLimit: "search", userRateLimit: "search" }
);
