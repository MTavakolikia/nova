import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db";
import { hashPassword } from "@/server/auth/password";
import { createSession } from "@/server/auth/session";
import { ensureSavedConversation } from "@/server/services/conversations";
import * as settingsRoute from "@/app/api/settings/route";

let user: { id: string; token: string };

function jsonRequest(method: string, body: unknown, token?: string): NextRequest {
  return new NextRequest("http://localhost:3000/api/settings", {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { cookie: `nova_session=${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

beforeAll(async () => {
  const created = await prisma.user.create({
    data: {
      email: "prefs-motion@test.dev",
      username: "prefs_motion",
      displayName: "Prefs Motion",
      passwordHash: await hashPassword("Str0ngPass!Prefs1"),
    },
    select: { id: true },
  });
  user = { id: created.id, token: (await createSession(created.id, {})).token };
  await ensureSavedConversation(created.id);
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { userId: user.id } });
  await prisma.user.deleteMany({ where: { id: user.id } });
  await prisma.$disconnect();
});

async function prefs() {
  const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { prefsJson: true } });
  return ((row.prefsJson ?? {}) as Record<string, unknown>);
}

describe("settings motion and appearance preferences API", () => {
  it("requires authentication", async () => {
    const res = await settingsRoute.PATCH(jsonRequest("PATCH", { preferences: { motion: { mode: "none" } } }), {} as never);
    expect(res.status).toBe(401);
  });

  it("persists and normalizes motion preferences on the user record", async () => {
    const res = await settingsRoute.PATCH(
      jsonRequest(
        "PATCH",
        {
          preferences: {
            motion: {
              mode: "minimal",
              categories: { decorative: "off", media: "on" },
              features: { particles: "off", aiStreaming: "off" },
            },
          },
        },
        user.token
      ),
      {} as never
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { preferences: { motion: Record<string, unknown> } };
    expect(body.preferences.motion).toMatchObject({
      version: 1,
      mode: "minimal",
      categories: { decorative: "off", media: "on", messaging: "inherit" },
      features: { particles: "off", aiStreaming: "off" },
    });
    const stored = (await prefs()).motion as Record<string, unknown>;
    expect(stored.mode).toBe("minimal");
    expect(stored.features).toEqual({ particles: "off", aiStreaming: "off" });
  });

  it("merges partial motion patches without discarding unrelated overrides", async () => {
    const res = await settingsRoute.PATCH(
      jsonRequest(
        "PATCH",
        { preferences: { motion: { mode: "full", features: { messageAppear: "off" } } } },
        user.token
      ),
      {} as never
    );
    expect(res.status).toBe(200);
    const motion = (await prefs()).motion as {
      mode: string;
      categories: Record<string, string>;
      features: Record<string, string>;
    };
    expect(motion.mode).toBe("full");
    expect(motion.categories.decorative).toBe("off");
    expect(motion.features).toEqual({ particles: "off", aiStreaming: "off", messageAppear: "off" });
  });

  it("rejects unknown motion keys and invalid modes with validation errors", async () => {
    const BadFeature = await settingsRoute.PATCH(
      jsonRequest("PATCH", { preferences: { motion: { features: { madeUpEffect: "off" } } } }, user.token),
      {} as never
    );
    expect(BadFeature.status).toBe(400);
    const badMode = await settingsRoute.PATCH(
      jsonRequest("PATCH", { preferences: { motion: { mode: "turbo" } } }, user.token),
      {} as never
    );
    expect(badMode.status).toBe(400);
    const badCategory = await settingsRoute.PATCH(
      jsonRequest("PATCH", { preferences: { motion: { categories: { unknown: "off" } } } }, user.token),
      {} as never
    );
    expect(badCategory.status).toBe(400);
    // Stored preferences are untouched by rejected requests.
    expect(((await prefs()).motion as { mode: string }).mode).toBe("full");
  });

  it("persists appearance accents, density and font size with partial merge", async () => {
    const first = await settingsRoute.PATCH(
      jsonRequest("PATCH", { preferences: { appearance: { accent: "emerald", density: "compact" } } }, user.token),
      {} as never
    );
    expect(first.status).toBe(200);
    expect((await prefs()).appearance).toEqual({ accent: "emerald", density: "compact" });
    const second = await settingsRoute.PATCH(
      jsonRequest("PATCH", { preferences: { appearance: { fontSize: "large" } } }, user.token),
      {} as never
    );
    expect(second.status).toBe(200);
    expect((await prefs()).appearance).toEqual({ accent: "emerald", density: "compact", fontSize: "large" });
    const invalid = await settingsRoute.PATCH(
      jsonRequest("PATCH", { preferences: { appearance: { accent: "neon" } } }, user.token),
      {} as never
    );
    expect(invalid.status).toBe(400);
  });

  it("keeps theme and locale working alongside motion and appearance", async () => {
    const res = await settingsRoute.PATCH(
      jsonRequest("PATCH", { preferences: { theme: "dark", locale: "fa" } }, user.token),
      {} as never
    );
    expect(res.status).toBe(200);
    const stored = await prefs();
    expect(stored.theme).toBe("dark");
    expect(stored.locale).toBe("fa");
    expect(stored.motion).toBeTruthy();
    expect(stored.appearance).toBeTruthy();
  });
});
