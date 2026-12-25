import { expect, test as base, type Page, type APIRequestContext } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hash } from "@node-rs/argon2";
import * as OTPAuth from "otpauth";
import { deriveTestDatabaseUrl } from "../test-db-url.mjs";

export const E2E_PORT = process.env.E2E_PORT || "3105";
export const BASE_URL = `http://localhost:${E2E_PORT}`;
export const CRON_SECRET = "e2e-cron-secret-0123456789";
/** Isolated PostgreSQL E2E database (E2E_DATABASE_URL or DATABASE_URL + `_e2e`). */
export const DB_URL = deriveTestDatabaseUrl("e2e");
export const EMAILS_FILE = resolve(process.cwd(), ".e2e-tmp", "emails.jsonl");
export const DEFAULT_PASSWORD = "E2ePassword!234";
export const SUPER_ADMIN_EMAIL = "e2e-admin@nova.test";
export const SUPER_ADMIN_USERNAME = "e2e_superadmin";
export const SUPER_ADMIN_PASSWORD = "E2eSuperAdmin!Pass2026";

export const db = new PrismaClient({ datasourceUrl: DB_URL });

/**
 * Extend the base test so every test gets a unique X-Forwarded-For address.
 * The E2E server runs with TRUST_PROXY=true, so IP-keyed rate limits stay
 * isolated per test while the application code paths remain unchanged.
 */
export const test = base.extend<{ testIp: string; applyTestIp: void }>({
  testIp: async ({}, provide, testInfo) => {
    let h = 2166136261;
    for (const ch of testInfo.testId) {
      h ^= ch.charCodeAt(0);
      h = Math.imul(h, 16777619);
    }
    const a = (h >>> 24) & 255;
    const b = (h >>> 16) & 255;
    const c = (h >>> 8) & 255;
    const ip = `10.${a}.${b}.${c || 1}`;
    await provide(ip);
  },
  applyTestIp: [
    async ({ context, testIp }, provide) => {
      await context.setExtraHTTPHeaders({ "x-forwarded-for": testIp });
      await provide();
    },
    { auto: true },
  ],
});

export { expect };

export async function isolateRateLimit(context: { setExtraHTTPHeaders: (h: Record<string, string>) => Promise<void> }, testInfo: { testId: string }) {
  let h = 2166136261;
  for (const ch of testInfo.testId) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  const ip = `10.${(h >>> 24) & 255}.${(h >>> 16) & 255}.${(h >>> 8) & 255 || 1}`;
  await context.setExtraHTTPHeaders({ "x-forwarded-for": ip });
  return ip;
}

let seq = 0;
export function unique(prefix = "t") {
  seq += 1;
  return `${prefix}_${randomBytes(3).toString("hex")}_${seq}`;
}

export interface TestUserOptions {
  prefix?: string;
  username?: string;
  email?: string;
  displayName?: string;
  password?: string;
  emailVerified?: boolean;
  bio?: string;
  statusText?: string;
}

export async function createUser(opts: TestUserOptions = {}) {
  const suffix = randomBytes(4).toString("hex");
  const prefix = (opts.prefix ?? "user").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 14) || "user";
  const username = (opts.username ?? `${prefix}_${suffix}`).toLowerCase();
  const email = (opts.email ?? `${username}@e2e.test`).toLowerCase();
  const password = opts.password ?? DEFAULT_PASSWORD;
  const passwordHash = await hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const user = await db.user.create({
    data: {
      email,
      username,
      displayName: opts.displayName ?? `Test ${prefix}`,
      bio: opts.bio ?? "",
      statusText: opts.statusText ?? "",
      passwordHash,
      emailVerified: opts.emailVerified === false ? null : new Date(),
    },
  });
  const saved = await db.conversation.create({
    data: { type: "SAVED", title: "Saved Messages", members: { create: { userId: user.id, role: "OWNER" } } },
    select: { id: true },
  });
  await db.userAISettings.upsert({
    where: { userId: user.id },
    update: {},
    create: { userId: user.id },
  });
  return { ...user, password, savedConversationId: saved.id };
}

export async function sessionFor(userId: string, deviceName = "E2E desktop") {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const session = await db.session.create({
    data: {
      userId,
      tokenHash,
      deviceName,
      userAgent: "Playwright E2E",
      ip: "10.0.0.1",
      mfaSatisfied: true,
      expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000),
    },
  });
  return { token, session };
}

export async function loginAs(page: Page, userId: string) {
  const { token } = await sessionFor(userId);
  const url = new URL(BASE_URL);
  await page.context().addCookies([
    { name: "nova_session", value: token, httpOnly: true, sameSite: "Lax", url: url.origin },
  ]);
  return token;
}

/** Open /app as a user and wait for the workspace shell to hydrate. */
export async function openWorkspace(page: Page, userId: string) {
  await loginAs(page, userId);
  await page.goto("/app");
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await expect(page.getByTitle("Realtime connected")).toBeVisible();
}

export interface ServerApiOptions {
  token?: string;
  ip?: string;
}

/** Call the app API directly with a session token (for setup/verification). */
export async function serverApi<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  opts: ServerApiOptions = {}
): Promise<{ status: number; data: T; rawText: string }> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers.cookie = `nova_session=${opts.token}`;
  if (opts.ip) headers["x-forwarded-for"] = opts.ip;
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const rawText = await res.text();
  let data: unknown = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = rawText;
  }
  return { status: res.status, data: data as T, rawText };
}

export async function apiAs<T = unknown>(token: string, method: string, path: string, body?: unknown) {
  // Derive a stable per-token IP so direct API setup/assertions never share a
  // rate-limit bucket with the browser context or other tests.
  let h = 2166136261;
  for (const ch of token) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  const ip = `10.${(h >>> 24) & 255}.${(h >>> 16) & 255}.${(h >>> 8) & 255 || 1}`;
  const res = await serverApi<T>(method, path, body, { token, ip });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`${method} ${path} failed (${res.status}): ${res.rawText}`);
  }
  return res.data;
}

export async function sendMessageAs(
  token: string,
  conversationId: string,
  content: string,
  extra: Record<string, unknown> = {}
) {
  const res = await apiAs<{ message: { id: string; seq: number; content: string } }>(
    token,
    "POST",
    `/api/conversations/${conversationId}/messages`,
    { type: "TEXT", content, ...extra }
  );
  return res.message;
}

export async function createInviteViaApi(
  token: string,
  conversationId: string,
  opts: { expiresInHours?: number | null; maxUses?: number | null } = {}
) {
  const res = await apiAs<{ invite: { id: string; token: string; url: string; expiresAt: string | null; maxUses: number | null } }>(
    token,
    "POST",
    `/api/conversations/${conversationId}/invite`,
    opts
  );
  return res.invite;
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error("waitFor timed out");
}

/** Browser-side fetch with the logged-in cookie (same-origin + test IP header). */
export async function browserApi<T = unknown>(page: Page, method: string, path: string, body?: unknown): Promise<T> {
  return page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        credentials: "same-origin",
      });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = text;
      }
      if (!res.ok) {
        const err = json as { error?: { message?: string } } | null;
        throw new Error(err?.error?.message ?? `Request failed (${res.status})`);
      }
      return json as T;
    },
    { method, path, body }
  );
}

/** Create a private conversation between two users directly in the DB. */
export async function createPrivateConversation(userId: string, peerUserId: string, title = "Private chat") {
  const conv = await db.conversation.create({
    data: {
      type: "PRIVATE",
      title,
      members: {
        create: [
          { userId, role: "MEMBER" },
          { userId: peerUserId, role: "MEMBER" },
        ],
      },
    },
    select: { id: true },
  });
  return conv.id;
}

export async function createGroupConversation(
  ownerId: string,
  opts: { title?: string; type?: "GROUP" | "CHANNEL"; memberIds?: string[] } = {}
) {
  const type = opts.type ?? "GROUP";
  const memberIds = (opts.memberIds ?? []).filter((id) => id !== ownerId);
  const conv = await db.conversation.create({
    data: {
      type,
      title: opts.title ?? unique(type.toLowerCase()),
      createdById: ownerId,
      members: {
        create: [
          { userId: ownerId, role: "OWNER" },
          ...memberIds.map((userId) => ({ userId, role: type === "CHANNEL" ? "SUBSCRIBER" : "MEMBER" })),
        ],
      },
    },
    select: { id: true },
  });
  return conv.id;
}

export async function addContact(ownerId: string, contactId: string) {
  await db.contact.upsert({
    where: { ownerId_contactId: { ownerId, contactId } },
    update: {},
    create: { ownerId, contactId },
  });
}

export interface CapturedEmail {
  to: string;
  subject: string;
  text: string;
  raw: string;
  at: string;
}

export function readEmails(): CapturedEmail[] {
  try {
    const raw = readFileSync(EMAILS_FILE, "utf8");
    return raw
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CapturedEmail);
  } catch {
    return [];
  }
}

export async function waitForEmail(to: string, contains?: string, timeoutMs = 10_000): Promise<CapturedEmail> {
  const wanted = to.toLowerCase();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const emails = readEmails();
    for (let i = emails.length - 1; i >= 0; i--) {
      const e = emails[i]!;
      if (e.to.toLowerCase() === wanted && (!contains || e.text.includes(contains) || e.raw.includes(contains))) {
        return e;
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`No email captured for ${to}${contains ? ` containing "${contains}"` : ""}`);
}

export function linkFromEmail(email: CapturedEmail, pathFragment: string): URL {
  // Handle quoted-printable soft line breaks just in case.
  const normalized = email.text.replace(/=\r?\n/g, "");
  const urls = normalized.match(/https?:\/\/[^\s"'<>]+/g) ?? [];
  const match = urls.map((u) => u.replace(/[.,;)]+$/, "")).find((u) => u.includes(pathFragment));
  if (!match) throw new Error(`No link containing ${pathFragment} in email: ${normalized}`);
  return new URL(match);
}

export function totpFor(secret: string): string {
  const totp = new OTPAuth.TOTP({
    issuer: "Nova",
    label: "nova",
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
  return totp.generate();
}

export async function uiLogin(page: Page, identifier: string, password: string, totp?: string) {
  await page.goto("/login");
  await page.getByLabel("Email or username").fill(identifier);
  await page.getByLabel("Password", { exact: true }).fill(password);
  if (totp) await page.getByLabel("Two-factor code (if enabled)").fill(totp);
  await page.getByRole("button", { name: "Log in" }).click();
}

export async function expectLoggedInWorkspace(page: Page) {
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible({ timeout: 15_000 });
}

export async function openChatFromList(page: Page, name: string | RegExp) {
  await page.getByRole("button", { name }).first().click();
}

export async function sendChatMessage(page: Page, text: string) {
  const composer = page.getByPlaceholder("Write a message…");
  await composer.fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

/** Trigger the background job tick (scheduled messages, reminders, cleanup). */
export async function runJobsTick() {
  const res = await fetch(`${BASE_URL}/api/jobs/tick`, {
    method: "POST",
    headers: { authorization: `Bearer ${CRON_SECRET}` },
  });
  if (!res.ok) throw new Error(`jobs/tick failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as { ok: boolean; results: Record<string, number | string> };
}

/** 1x1 transparent PNG used for avatar/image attachment tests. */
export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

export async function cleanupDatabaseForRun() {
  // Reserved for future per-file cleanup; the server starts from a fresh DB copy.
}

// Keep Playwright's APIRequestContext type referenced for helper overloads.
export type { APIRequestContext };
