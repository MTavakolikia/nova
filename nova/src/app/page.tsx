import { cookies } from "next/headers";
import { sha256 } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { Workspace } from "@/features/messaging/workspace";

export const dynamic = "force-dynamic";

/**
 * Entry point: renders the workspace for authenticated users or the login
 * screen for anonymous visitors — always HTTP 200 at "/" (the gateway and
 * preview require no redirect at the root).
 */
export default async function Home() {
  const token = (await cookies()).get("nova_session")?.value;
  let authed = false;
  if (token) {
    try {
      const session = await prisma.session.findUnique({
        where: { tokenHash: sha256(token) },
        select: { revokedAt: true, expiresAt: true, user: { select: { deletedAt: true, suspendedAt: true } } },
      });
      authed = Boolean(
        session &&
          !session.revokedAt &&
          session.expiresAt > new Date() &&
          !session.user.deletedAt &&
          !session.user.suspendedAt
      );
    } catch {
      authed = false;
    }
  }

  if (authed) return <Workspace />;

  // Anonymous: show the login screen directly at "/".
  const { LoginScreen } = await import("@/features/auth/login-screen");
  return <LoginScreen />;
}
