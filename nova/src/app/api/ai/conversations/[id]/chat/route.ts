import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/server/auth/session";
import { startAIChat } from "@/server/ai/chat";
import { ApiError, clientIp, isSameOriginRequest } from "@/server/security/api";
import { checkLimit } from "@/server/security/rate-limit";
import { audit } from "@/server/audit";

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
 *   event: done    data: {"messageId":"..."}
 *   event: error   data: {"message":"..."}
 *
 * The stream is an authorized, per-user rate-limited pipeline with the same
 * CSRF/origin protections as JSON routes. Provider errors never leak
 * credentials or raw internals to the client.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  let auth;
  try {
    auth = await requireUser(req);
  } catch {
    return NextResponse.json({ error: { code: "unauthorized", message: "Authentication required" } }, { status: 401 });
  }

  const contentType = req.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return NextResponse.json(
      { error: { code: "unsupported_media_type", message: "Content-Type must be application/json" } },
      { status: 415 }
    );
  }
  if (!isSameOriginRequest(req)) {
    return NextResponse.json({ error: { code: "csrf_origin_mismatch", message: "Cross-origin request rejected" } }, { status: 403 });
  }

  const limit = checkLimit("aiRequest", `${auth.userId}:${clientIp(req)}`);
  if (!limit.allowed) {
    await audit(auth.userId, "AI_RATE_LIMITED", { ip: clientIp(req) });
    return NextResponse.json(
      { error: { code: "rate_limited", message: "Too many AI requests" } },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } }
    );
  }

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch {
    return NextResponse.json({ error: { code: "validation_error", message: "Invalid body" } }, { status: 400 });
  }

  const { id } = await (ctx as Params)["params"];
  if (!id || id.length > 64) {
    return NextResponse.json({ error: { code: "validation_error", message: "Invalid conversation id" } }, { status: 400 });
  }

  const abortController = new AbortController();

  let stream: AsyncGenerator<unknown, void, undefined>;
  try {
    const result = await startAIChat({
      conversationId: id,
      userId: auth.userId,
      content: body.content,
      providerKey: body.providerKey,
      modelKey: body.modelKey,
      signal: abortController.signal,
    });
    stream = result.stream as AsyncGenerator<unknown, void, undefined>;
  } catch (err) {
    if (err instanceof ApiError) {
      return NextResponse.json({ error: { code: err.code, message: err.message } }, { status: err.status });
    }
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        level: "error",
        msg: "ai_chat_start_failed",
        userId: auth.userId,
        err: err instanceof Error ? err.stack : String(err),
      })
    );
    return NextResponse.json({ error: { code: "ai_error", message: "AI request failed" } }, { status: 500 });
  }

  const encoder = new TextEncoder();
  let clientClosed = false;
  const eventStream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (clientClosed) return false;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          return true;
        } catch {
          // Client disconnected and the stream was cancelled.
          clientClosed = true;
          return false;
        }
      };
      try {
        for await (const ev of stream) {
          if (clientClosed) break;
          const e = ev as { type: string; text?: string; id?: string; message?: string };
          if (e.type === "text-delta") {
            if (!send("delta", { text: e.text })) break;
          } else if (e.type === "assistant-message") send("done", { messageId: e.id });
          else if (e.type === "error") {
            console.error(
              JSON.stringify({
                ts: new Date().toISOString(),
                level: "error",
                msg: "ai_chat_provider_error",
                userId: auth.userId,
                conversationId: id,
                err: e.message?.slice(0, 300),
              })
            );
            send("error", { message: "AI provider request failed" });
          }
          // usage/tool events stay server-side (audit) — not exposed to client
        }
        if (!clientClosed) send("end", {});
      } catch (err) {
        if (!clientClosed) {
          console.error(
            JSON.stringify({
              ts: new Date().toISOString(),
              level: "error",
              msg: "ai_chat_stream_failed",
              userId: auth.userId,
              conversationId: id,
              err: err instanceof Error ? err.stack : String(err),
            })
          );
          send("error", { message: "AI stream interrupted" });
          send("end", {});
        }
      } finally {
        clientClosed = true;
        try {
          controller.close();
        } catch {
          /* stream already closed/cancelled */
        }
      }
    },
    cancel() {
      clientClosed = true;
      abortController.abort();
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
