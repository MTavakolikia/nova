/**
 * E2E server launcher used by Playwright's `webServer`.
 *
 * - Resets/migrates the isolated PostgreSQL E2E database using Prisma
 *   Migrate (`migrate reset`), never touching the development database.
 * - Uses an isolated local uploads directory.
 * - Starts a tiny in-process SMTP sink so registration / password-reset emails
 *   (and their links) can be verified end-to-end without external services.
 * - Launches the production Next.js + WebSocket server through `scripts/run.mjs`
 *   (which loads `.env` while letting these ambient variables win).
 */
import { execSync } from "node:child_process";
import { mkdirSync, rmSync, appendFileSync } from "node:fs";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { spawn } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deriveTestDatabaseUrl } from "../test-db-url.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmpDir = resolve(root, ".e2e-tmp");
const uploadsDir = resolve(tmpDir, "uploads");
const emailsFile = resolve(tmpDir, "emails.jsonl");

rmSync(tmpDir, { recursive: true, force: true });
mkdirSync(uploadsDir, { recursive: true });

// Reset and migrate the isolated PostgreSQL E2E database (schema only; tests
// create their own users and server.js bootstraps the super admin).
const e2eUrl = deriveTestDatabaseUrl("e2e");
try {
  execSync("npx prisma migrate reset --force --skip-generate --skip-seed", {
    cwd: root,
    env: { ...process.env, NODE_ENV: "test", DATABASE_URL: e2eUrl, DIRECT_URL: e2eUrl },
    stdio: "pipe",
    shell: process.platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : "/bin/sh",
  });
} catch {
  console.error("Failed to reset/migrate the E2E PostgreSQL test database. Ensure PostgreSQL is running and DATABASE_URL is a valid PostgreSQL URL.");
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Minimal SMTP sink: accepts mail, records raw messages to emails.jsonl.
// ---------------------------------------------------------------------------
const smtpPort = Number(process.env.E2E_SMTP_PORT || 2525);

function parseEmail(raw, rcptTo) {
  const splitAt = raw.indexOf("\r\n\r\n");
  const headerBlock = splitAt === -1 ? raw : raw.slice(0, splitAt);
  const body = splitAt === -1 ? "" : raw.slice(splitAt + 4);
  const headers = {};
  let current = "";
  for (const line of headerBlock.split("\r\n")) {
    if (/^[ \t]/.test(line) && current) {
      headers[current] += " " + line.trim();
    } else {
      const idx = line.indexOf(":");
      if (idx > 0) {
        current = line.slice(0, idx).trim().toLowerCase();
        headers[current] = line.slice(idx + 1).trim();
      }
    }
  }
  let text = body;
  const encoding = (headers["content-transfer-encoding"] ?? "").toLowerCase();
  if (/quoted-printable/.test(encoding)) {
    // Decode in a single pass over raw bytes. Replacing `=3D` first and then
    // decoding the remaining `=XX` sequences corrupts text such as `=3DFD...`.
    const bytes = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === "=") {
        if (text[i + 1] === "\r" && text[i + 2] === "\n") {
          i += 2;
          continue;
        }
        if (text[i + 1] === "\n") {
          i += 1;
          continue;
        }
        const hex = text.slice(i + 1, i + 3);
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
          bytes.push(parseInt(hex, 16));
          i += 2;
          continue;
        }
      }
      const code = ch.charCodeAt(0);
      if (code < 0x80) bytes.push(code);
      else bytes.push(...Buffer.from(ch, "utf8"));
    }
    text = Buffer.from(bytes).toString("utf8");
  } else if (/base64/.test(encoding)) {
    text = Buffer.from(text.replace(/\s+/g, ""), "base64").toString("utf8");
  }
  // Decode RFC 2047 encoded subject words (e.g. `=?UTF-8?Q?...?=`).
  const subject = (headers.subject ?? "").replace(
    /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
    (_m, _charset, enc, value) => {
      if (/^b$/i.test(enc)) return Buffer.from(value, "base64").toString("utf8");
      return decodeQuotedPrintableText(value.replace(/_/g, " "));
    }
  );
  return {
    to: (rcptTo[0] ?? headers.to ?? "").replace(/[<>]/g, "").trim(),
    subject,
    text,
    raw,
    at: new Date().toISOString(),
  };
}

function decodeQuotedPrintableText(input) {
  const bytes = [];
  for (let i = 0; i < input.length; i++) {
    if (input[i] === "=") {
      const hex = input.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    bytes.push(input.charCodeAt(i) & 0xff);
  }
  return Buffer.from(bytes).toString("utf8");
}

const smtpServer = createServer((socket) => {
  socket.write("220 localhost ESMTP nova-e2e\r\n");
  let buffer = "";
  let inData = false;
  let dataLines = [];
  let rcptTo = [];
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let idx;
    while ((idx = buffer.indexOf("\r\n")) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      if (inData) {
        if (line === ".") {
          inData = false;
          const raw = dataLines.join("\r\n");
          dataLines = [];
          const email = parseEmail(raw, rcptTo);
          appendFileSync(emailsFile, JSON.stringify(email) + "\n", "utf8");
          rcptTo = [];
          socket.write("250 2.0.0 OK queued\r\n");
        } else {
          dataLines.push(line.startsWith("..") ? line.slice(1) : line);
        }
        continue;
      }
      const upper = line.toUpperCase();
      if (upper.startsWith("EHLO")) {
        socket.write("250-localhost\r\n250 SIZE 52428800\r\n");
      } else if (upper.startsWith("HELO")) {
        socket.write("250 localhost\r\n");
      } else if (upper.startsWith("MAIL FROM")) {
        rcptTo = [];
        socket.write("250 2.1.0 OK\r\n");
      } else if (upper.startsWith("RCPT TO")) {
        const m = line.match(/<([^>]+)>/);
        if (m) rcptTo.push(m[1]);
        socket.write("250 2.1.5 OK\r\n");
      } else if (upper.startsWith("DATA")) {
        inData = true;
        socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
      } else if (upper.startsWith("RSET") || upper.startsWith("NOOP")) {
        socket.write("250 OK\r\n");
      } else if (upper.startsWith("QUIT")) {
        socket.write("221 Bye\r\n");
        socket.end();
      } else {
        socket.write("250 OK\r\n");
      }
    }
  });
  socket.on("error", () => {});
});

await new Promise((resolveListen) => smtpServer.listen(smtpPort, "127.0.0.1", resolveListen));

// ---------------------------------------------------------------------------
// Mock OpenAI-compatible upstream so AI streaming is covered end-to-end
// without external network access or credentials.
// ---------------------------------------------------------------------------
const mockAiServer = createHttpServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk.toString("utf8");
  });
  req.on("end", () => {
    if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Not found" } }));
      return;
    }
    let body = {};
    try {
      body = JSON.parse(raw || "{}");
    } catch {
      /* default */
    }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const prompt = typeof lastUser?.content === "string" ? lastUser.content : "";
    const slow = prompt.includes("slow-stream");
    const chunks = slow
      ? Array.from({ length: 40 }, (_, i) => `chunk-${i} `)
      : ["Hello ", "from ", "the ", "Nova ", "mock ", "upstream."];

    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const writeEvent = (payload) => {
      if (res.writableEnded || res.destroyed) return false;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      return true;
    };

    let index = 0;
    let timer = null;
    const sendNext = () => {
      if (res.writableEnded || res.destroyed) return;
      if (index < chunks.length) {
        writeEvent({ choices: [{ delta: { content: chunks[index++] } }] });
        timer = setTimeout(sendNext, slow ? 100 : 10);
        return;
      }
      writeEvent({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 8 } });
      res.write("data: [DONE]\n\n");
      res.end();
    };
    res.on("close", () => {
      if (timer) clearTimeout(timer);
    });
    sendNext();
  });
});
await new Promise((resolveListen) => mockAiServer.listen(0, "127.0.0.1", resolveListen));
const mockAiAddress = mockAiServer.address();
const mockAiPort = typeof mockAiAddress === "object" && mockAiAddress ? mockAiAddress.port : 0;
const mockAiBaseUrl = `http://127.0.0.1:${mockAiPort}/v1`;

const port = process.env.E2E_PORT || "3105";
const baseUrl = `http://localhost:${port}`;
const cronSecret = "e2e-cron-secret-0123456789";

const envArgs = [
  "NODE_ENV=production",
  `PORT=${port}`,
  `DATABASE_URL=${e2eUrl}`,
  `DIRECT_URL=${e2eUrl}`,
  `APP_URL=${baseUrl}`,
  `STORAGE_DRIVER=local`,
  `STORAGE_LOCAL_DIR=${uploadsDir.replace(/\\/g, "/")}`,
  "ENABLE_INTERNAL_SCHEDULER=false",
  "TRUST_PROXY=true",
  `CRON_SECRET=${cronSecret}`,
  "SMTP_HOST=127.0.0.1",
  `SMTP_PORT=${smtpPort}`,
  "EMAIL_FROM=Nova <no-reply@nova.e2e>",
  "OPENAI_API_KEY=e2e-mock-openai-key",
  `OPENAI_BASE_URL=${mockAiBaseUrl}`,
  "SUPER_ADMIN_EMAIL=e2e-admin@nova.test",
  "SUPER_ADMIN_USERNAME=e2e_superadmin",
  "SUPER_ADMIN_NAME=E2E Super Admin",
  "SUPER_ADMIN_PASSWORD=E2eSuperAdmin!Pass2026",
  "SERVER_ENCRYPTION_KEY=e2e_encryption_key_0123456789abcdef0123456789abcdef",
];

const child = spawn(
  process.execPath,
  ["scripts/run.mjs", ...envArgs, "node", "server.js"],
  { cwd: root, stdio: "inherit" }
);

let exiting = false;
function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  try {
    child.kill();
  } catch {
    /* already gone */
  }
  try {
    smtpServer.close();
  } catch {
    /* already closed */
  }
  try {
    mockAiServer.close();
  } catch {
    /* already closed */
  }
  process.exit(code);
}
process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
child.on("exit", (code) => shutdown(code ?? 0));
