import {
  test,
  expect,
  createUser,
  openWorkspace,
  sessionFor,
  apiAs,
  serverApi,
  db,
} from "./helpers";

async function enableConsent(userId: string) {
  const token = (await sessionFor(userId, "AI API")).token;
  await apiAs(token, "PATCH", "/api/ai/usage", {
    providerConsent: true,
    allowTools: true,
    dailyTokenLimit: 100000,
  });
  return token;
}

async function openAiPanel(page: import("@playwright/test").Page) {
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "AI Assistant" })
    .click();
  const ai = page.locator('aside[aria-label="AI assistant"]');
  await expect(ai).toBeVisible();
  return ai;
}

async function chooseMockOpenAi(ai: import("@playwright/test").Locator) {
  await ai.getByTitle("Model").click();
  await ai.getByRole("button", { name: /OpenAI GPT-4o mini/ }).click();
}

test.describe("AI assistant", () => {
  test("streams a reply from the provider, records usage and manages conversations", async ({ page }) => {
    const user = await createUser({ prefix: "aichat", displayName: "AI Owner" });
    await enableConsent(user.id);
    await openWorkspace(page, user.id);
    const ai = await openAiPanel(page);
    const conversationSelect = ai.getByLabel("AI conversation");
    await expect(conversationSelect.locator("option")).toHaveCount(1, { timeout: 10_000 });
    await expect.poll(() => conversationSelect.inputValue()).not.toBe("");
    const firstConvId = await conversationSelect.inputValue();

    await chooseMockOpenAi(ai);
    await expect(ai.getByTitle("Model")).toContainText("gpt-4o-mini");
    await ai.getByPlaceholder("Write a message…").fill("hello stream");
    await ai.getByRole("button", { name: "Send", exact: true }).click();
    await expect(ai.getByText("Hello from the Nova mock upstream.")).toBeVisible({ timeout: 15_000 });

    await expect
      .poll(async () => db.aIMessage.count({ where: { conversationId: firstConvId, role: "assistant" } }), {
        timeout: 8000,
      })
      .toBe(1);
    const assistant = await db.aIMessage.findFirstOrThrow({
      where: { conversationId: firstConvId, role: "assistant" },
    });
    expect(assistant.content).toBe("Hello from the Nova mock upstream.");
    expect(assistant.model).toBe("openai/gpt-4o-mini");
    const userMessage = await db.aIMessage.findFirstOrThrow({
      where: { conversationId: firstConvId, role: "user" },
    });
    expect(userMessage.content).toBe("hello stream");
    await expect
      .poll(async () => {
        const usage = await db.aIUsage.findFirst({ where: { userId: user.id } });
        return usage && {
          provider: usage.provider,
          model: usage.model,
          tokensIn: usage.tokensIn,
          tokensOut: usage.tokensOut,
        };
      })
      .toEqual({ provider: "openai", model: "gpt-4o-mini", tokensIn: 12, tokensOut: 8 });

    // Start a new AI conversation and send a second prompt.
    await ai.getByTitle("New AI conversation").click();
    await expect(conversationSelect.locator("option")).toHaveCount(2, { timeout: 10_000 });
    await expect.poll(() => conversationSelect.inputValue()).not.toBe(firstConvId);
    const secondConvId = await conversationSelect.inputValue();
    await ai.getByPlaceholder("Write a message…").fill("second hello");
    await ai.getByRole("button", { name: "Send", exact: true }).click();
    await expect(ai.getByText("second hello")).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () => db.aIConversation.count({ where: { userId: user.id, deletedAt: null } }))
      .toBe(2);
    await expect
      .poll(async () => db.aIMessage.count({ where: { conversationId: secondConvId, role: "assistant" } }), {
        timeout: 8000,
      })
      .toBe(1);

    // Switch back to the first conversation; its history is isolated.
    await conversationSelect.selectOption(firstConvId);
    await expect(ai.getByText("hello stream")).toBeVisible();
    await expect(ai.getByText("second hello")).toHaveCount(0);
    await conversationSelect.selectOption(secondConvId);
    await expect(ai.getByText("second hello")).toBeVisible();
    await expect(ai.getByText("hello stream")).toHaveCount(0);
  });

  test("requires explicit provider consent before sending any AI request", async ({ page }) => {
    const user = await createUser({ prefix: "ainoai", displayName: "No Consent" });
    const token = (await sessionFor(user.id, "AI API No Consent")).token;
    await openWorkspace(page, user.id);
    const ai = await openAiPanel(page);
    const conversationSelect = ai.getByLabel("AI conversation");
    await expect(conversationSelect.locator("option")).toHaveCount(1, { timeout: 10_000 });
    await expect.poll(() => conversationSelect.inputValue()).not.toBe("");
    const convId = await conversationSelect.inputValue();

    await ai.getByPlaceholder("Write a message…").fill("should be blocked");
    await ai.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      ai.getByText("Enable AI data-processing consent in Settings before using AI features")
    ).toBeVisible({ timeout: 10_000 });
    expect(await db.aIMessage.count({ where: { conversationId: convId } })).toBe(0);
    expect(await db.aIUsage.count({ where: { userId: user.id } })).toBe(0);

    // API returns the same consent error without accepting the request.
    const rejected = await serverApi<{ error: { code: string; message: string } }>(
      "POST",
      `/api/ai/conversations/${convId}/chat`,
      { content: "blocked again" },
      { token }
    );
    expect(rejected.status).toBe(403);
    expect((rejected.data as { error: { code: string } }).error.code).toBe("ai_consent_required");
    expect(await db.aIMessage.count({ where: { conversationId: convId } })).toBe(0);
  });

  test("stop generation aborts a slow stream and returns the composer to idle", async ({ page }) => {
    const user = await createUser({ prefix: "aistop", displayName: "AI Stop Owner" });
    await enableConsent(user.id);
    await openWorkspace(page, user.id);
    const ai = await openAiPanel(page);
    await expect(ai.getByLabel("AI conversation").locator("option")).toHaveCount(1, { timeout: 10_000 });
    await expect.poll(() => ai.getByLabel("AI conversation").inputValue()).not.toBe("");
    await chooseMockOpenAi(ai);

    await ai.getByPlaceholder("Write a message…").fill("slow-stream please");
    await ai.getByRole("button", { name: "Send", exact: true }).click();
    await expect(ai.getByText(/chunk-0/)).toBeVisible({ timeout: 8000 });
    await expect(ai.getByTitle("Stop")).toBeVisible();
    await ai.getByTitle("Stop").click();

    await expect(ai.getByTitle("Stop")).toHaveCount(0, { timeout: 5000 });
    await expect(ai.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await expect(ai.getByPlaceholder("Write a message…")).toBeEnabled();
    // No full 40-chunk response should have been persisted after the abort.
    const assistantMessages = await db.aIMessage.findMany({
      where: { conversation: { userId: user.id }, role: "assistant" },
    });
    for (const m of assistantMessages) {
      expect(m.content).not.toContain("chunk-39");
    }
  });
});
