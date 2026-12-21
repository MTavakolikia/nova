import { prisma } from "@/server/db";

/** Parse a JSON privacy settings blob defensively. */
export function parsePrivacy(json: string | null | undefined): Record<string, unknown> {
  try {
    const parsed = JSON.parse(json || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Compute each user's avatar file id as visible to `viewerId`, honoring the
 * target's `profilePhoto` privacy setting:
 *  - "everyone" (default): visible
 *  - "contacts": visible only when the target has the viewer in their contacts
 *  - "nobody": hidden
 * Returns a map of userId -> avatarFileId | null.
 */
export async function visibleAvatarMap(
  viewerId: string,
  users: Array<{ id: string; avatarFileId: string | null; privacyJson: string | null }>
): Promise<Map<string, string | null>> {
  const result = new Map<string, string | null>();
  const contactOnly: string[] = [];
  for (const user of users) {
    const setting = parsePrivacy(user.privacyJson).profilePhoto ?? "everyone";
    if (setting === "everyone") {
      result.set(user.id, user.avatarFileId);
    } else {
      result.set(user.id, null);
      if (setting === "contacts") contactOnly.push(user.id);
    }
  }
  if (contactOnly.length > 0) {
    const reverseContacts = await prisma.contact.findMany({
      where: { ownerId: { in: contactOnly }, contactId: viewerId },
      select: { ownerId: true },
    });
    for (const r of reverseContacts) {
      const user = users.find((u) => u.id === r.ownerId);
      if (user) result.set(user.id, user.avatarFileId);
    }
  }
  return result;
}
