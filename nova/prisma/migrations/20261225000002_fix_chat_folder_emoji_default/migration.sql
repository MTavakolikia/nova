-- The generated baseline migration encoded the ChatFolder.emoji default
-- incorrectly. Align the database default with prisma/schema.prisma.
ALTER TABLE "ChatFolder" ALTER COLUMN "emoji" SET DEFAULT '📁';
