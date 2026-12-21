/**
 * WS real-time smoke test (self-contained):
 * 1. Logs in as alice and bob via the REST API.
 * 2. Finds their shared private conversation.
 * 3. Bob subscribes over WebSocket; Alice posts a message via REST.
 * 4. Passes when the message arrives at Bob in real time.
 */
import WebSocket from "ws";

const BASE = "http://localhost:3000";

async function login(identifier) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ identifier, password: "NovaDemo!2026x" }),
  });
  if (!res.ok) throw new Error(`login ${identifier} failed: ${res.status}`);
  const setCookie = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
  const c = setCookie.filter((s) => s.startsWith("nova_session"));
  return c.map((s) => s.split(";")[0]).join("; ");
}

const [aliceCookie, bobCookie] = await Promise.all([
  login("alice@nova.demo"),
  login("bob@nova.demo"),
]);

const convs = await (
  await fetch(`${BASE}/api/conversations`, { headers: { cookie: bobCookie } })
).json();
const conv = convs.conversations.find(
  (c) => c.type === "PRIVATE" && c.memberCount === 2
);
if (!conv) {
  console.error("FAIL: no shared private conversation found for bob");
  process.exit(1);
}

const ws = new WebSocket("ws://localhost:3000/ws", {
  headers: { cookie: bobCookie },
});

ws.on("open", () => {
  console.log("bob connected");
  ws.send(JSON.stringify({ type: "subscribe", conversationId: conv.id }));
});

let gotHello = false;
let gotSubscribed = false;
ws.on("message", (raw) => {
  const ev = JSON.parse(raw.toString());
  console.log("<<", JSON.stringify(ev).slice(0, 160));
  if (ev.type === "hello" && !gotHello) {
    gotHello = true;
    console.log("hello ok");
  }
  if (ev.type === "subscribed") {
    gotSubscribed = true;
    console.log("subscribed ok");
    send();
  }
  if (ev.type === "message:new") {
    console.log("REALTIME RECEIVED:", ev.message.content);
    console.log(`PASS (hello=${gotHello} subscribed=${gotSubscribed})`);
    ws.close();
    process.exit(0);
  }
});

ws.on("error", (e) => {
  console.error("ws error", e.message);
  process.exit(1);
});

async function send() {
  const res = await fetch(`${BASE}/api/conversations/${conv.id}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: aliceCookie },
    body: JSON.stringify({
      type: "TEXT",
      content: "Real-time ping " + new Date().toISOString(),
    }),
  });
  console.log("alice send status:", res.status);
}

setTimeout(() => {
  console.error("TIMEOUT — no message received over WS");
  process.exit(1);
}, 10000);
