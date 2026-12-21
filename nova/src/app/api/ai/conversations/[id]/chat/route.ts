import { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/server/auth/session";
import { startAIChat } from "@/server/ai/chat";
import { clientIp } from "@/server/security/api";
import { checkLimit } from "@/server/security/rate-limit";
import { prisma } from "@/server/db";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  content: z.string().min(1).max(16000),
  providerKey: z.string().max(32).optional(),
  modelKey: z.string().max(64).optional(),
});

/**
 * POST /api/ai/conversations/:id/chat — streaming chat (text/event-stream).
 *
 * Events:
 *   event: delta   data: {"text":"..."}
 *   event: done    data: {"messageId":"...","usage":{...}}
 *   event: error   data: {"message":"..."}
 *
 * The stream is an authorized, per-user rate-limited pipeline. Provider
 * errors never leak credentials — messages are scrubbed at the adapter layer.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  let auth;
  try {
    auth = await requireUser(req);
  } catch {
    return NextResponse.json({ error: { code: "unauthorized", message: "Authentication required" } }, { status: 401 });
  }

  const limit = checkLimit("aiRequest", `${auth.userId}:${clientIp(req)}`);
  if (!limit.allowed) {
    return NextResponse.json({ error: { code: "rate_limited", message: "Too many AI requests" } }, { status: 429 });
  }

  const { id } = await (ctx as Params)["params"];
  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: { code: "validation_error", message: "Invalid body" } }, { status: 400 });
  }

  let stream: AsyncGenerator<unknown, void, undefined>;
  try {
    const result = await startAIChat({
      conversationId: id,
      userId: auth.userId,
      content: body.content,
      providerKey: body.providerKey,
      modelKey: body.modelKey,
    });
    stream = result.stream as AsyncGenerator<unknown, void, undefined>;
  } catch (err) {
    const status = (err as { status?: number }).status ?? 500;
    const code = (err as { code?: string }).code ?? "ai_error";
    const message = err instanceof Error ? err.message : "AI request failed";
    return NextResponse.json({ error: { code, message } }, { status });
  }

  const encoder = new TextEncoder();
  const eventStream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      try {
        for await (const ev of stream) {
          const e = ev as { type: string; text?: string; id?: string; message?: string };
          if (e.type === "text-delta") send("delta", { text: e.text });
          else if (e.type === "assistant-message") send("done", { messageId: e.id });
          else if (e.type === "error") send("error", { message: e.message });
          // usage/tool events stay server-side (audit) — not exposed to client
        }
        send("end", {});
      } catch (err) {
        send("error", { message: err instanceof Error ? err.message : "stream failed" });
        send("end", {});
      } finally {
        controller.close();
      }
    },
  });

  return new NextResponse(eventStream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}

void prisma;
