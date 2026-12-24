import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { sha256 } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { Workspace } from "@/features/messaging/workspace";

export const dynamic = "force-dynamic";

export default async function AppPage() {
  const token = (await cookies()).get("nova_session")?.value;
  let userId: string | null = null;
  if (token) {
    try {
      const session = await prisma.session.findUnique({
        where: { tokenHash: sha256(token) },
        select: { revokedAt: true, expiresAt: true, userId: true, user: { select: { deletedAt: true, suspendedAt: true } } },
      });
      if (
        session &&
        !session.revokedAt &&
        session.expiresAt > new Date() &&
        !session.user.deletedAt &&
        !session.user.suspendedAt
      ) {
        userId = session.userId;
      }
    } catch {
      userId = null;
    }
  }
  if (!userId) redirect("/login");

  return <Workspace />;
}
