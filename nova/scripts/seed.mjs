/**
 * Seed script: demo users + conversations so a fresh deployment is
 * explorable. Idempotent — skips seeding if demo users already exist.
 *
 * Usage: npm run db:seed
 */
import { PrismaClient } from "@prisma/client";
import { hash } from "@node-rs/argon2";
import {
  describeDatabaseTarget,
  getRuntimeDatabaseUrl,
  parsePostgresUrl,
} from "../server/runtime-config.mjs";

function createPrisma() {
  const raw = parsePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL");
  const runtimeUrl = getRuntimeDatabaseUrl(raw.toString());
  return new PrismaClient({ datasourceUrl: runtimeUrl, errorFormat: "minimal" });
}

const prisma = createPrisma();

async function main() {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch (err) {
    console.error(
      `PostgreSQL is unavailable at ${describeDatabaseTarget(parsePostgresUrl(process.env.DATABASE_URL, "DATABASE_URL").toString())}: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
  }
  const existingUsers = await prisma.user.count();
  const existingConversations = await prisma.conversation.count();
  if (existingUsers > 0 && existingConversations > 0) {
    console.log("Seed skipped: demo data already exists.");
    return;
  }
  // Partial previous seed → reset cleanly and start over.
  // Remove dependent rows in FK-safe order before re-seeding partial data.
  await prisma.message.deleteMany({});
  await prisma.conversation.deleteMany({});
  await prisma.contact.deleteMany({});
  await prisma.notification.deleteMany({});
  await prisma.userAISettings.deleteMany({});
  await prisma.user.deleteMany({});

  const passwordHash = await hash("NovaDemo!2026x");
  const alice = await prisma.user.create({
    data: {
      email: "alice@nova.demo", username: "alice", displayName: "Alice Chen",
      bio: "Product designer. Coffee first.", passwordHash, emailVerified: new Date(),
    },
  });
  const bob = await prisma.user.create({
    data: {
      email: "bob@nova.demo", username: "bob", displayName: "Bob Mansour",
      bio: "Backend engineer · UTC+3", passwordHash, emailVerified: new Date(),
    },
  });
  const carol = await prisma.user.create({
    data: {
      email: "carol@nova.demo", username: "carol", displayName: "Carol Diaz",
      bio: "AI research", passwordHash, emailVerified: new Date(),
    },
  });

  await prisma.userAISettings.createMany({
    data: [alice.id, bob.id, carol.id].map((userId) => ({ userId })),
  });

  // Saved messages
  for (const user of [alice, bob, carol]) {
    await prisma.conversation.create({
      data: { type: "SAVED", title: "Saved Messages", members: { create: { userId: user.id, role: "OWNER" } } },
    });
  }

  // Private conversation alice <-> bob
  const dm = await prisma.conversation.create({
    data: {
      type: "PRIVATE",
      members: { create: [{ userId: alice.id }, { userId: bob.id }] },
    },
  });
  await prisma.message.createMany({
    data: [
      { conversationId: dm.id, senderId: alice.id, seq: 1, content: "Hey Bob! Welcome to Nova 👋" },
      { conversationId: dm.id, senderId: bob.id, seq: 2, content: "Looks great. The real-time engine feels snappy." },
      { conversationId: dm.id, senderId: alice.id, seq: 3, content: "Try the AI assistant — click the sparkle icon in any chat." },
    ],
  });

  // Group
  const group = await prisma.conversation.create({
    data: {
      type: "GROUP", title: "Nova Launch Team", description: "Coordination for the v1 launch",
      createdById: alice.id,
      members: {
        create: [
          { userId: alice.id, role: "OWNER" },
          { userId: bob.id, role: "ADMIN" },
          { userId: carol.id, role: "MEMBER" },
        ],
      },
    },
  });
  await prisma.message.createMany({
    data: [
      { conversationId: group.id, senderId: alice.id, seq: 4, content: "Launch checklist is in the pinned message." },
      { conversationId: group.id, senderId: carol.id, seq: 5, content: "AI usage dashboards are ready for review." },
    ],
  });
  await prisma.message.update({
    where: { id: (await prisma.message.findFirst({ where: { conversationId: group.id, seq: 4 } })).id },
    data: { pinnedAt: new Date() },
  });

  // Channel
  const channel = await prisma.conversation.create({
    data: {
      type: "CHANNEL", title: "Nova Announcements", description: "Product updates — broadcast only",
      createdById: alice.id,
      members: {
        create: [
          { userId: alice.id, role: "OWNER" },
          { userId: bob.id, role: "SUBSCRIBER" },
          { userId: carol.id, role: "SUBSCRIBER" },
        ],
      },
    },
  });
  await prisma.message.createMany({
    data: [
      { conversationId: channel.id, senderId: alice.id, seq: 6, content: "🎉 Nova v1.0 is live! Highlights: real-time messaging, groups, channels, and the built-in AI assistant." },
    ],
  });

  await prisma.contact.createMany({
    data: [
      { ownerId: alice.id, contactId: bob.id },
      { ownerId: alice.id, contactId: carol.id },
      { ownerId: bob.id, contactId: alice.id },
    ],
  });

  console.log("Seeded demo users: alice@nova.demo / bob@nova.demo / carol@nova.demo (password: NovaDemo!2026x)");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
