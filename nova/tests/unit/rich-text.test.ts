import { describe, expect, it } from "vitest";
import {
  MAX_RICH_TEXT_ENTITIES,
  parseRichText,
  richTextToPlain,
  sanitizeLinkUrl,
  sanitizeMessageEntities,
} from "@/shared/text/rich-text";

describe("rich text parser", () => {
  it("parses bold, italic, underline, strikethrough and spoiler markers", () => {
    const parsed = parseRichText("Hello **bold** and *italic* __under__ ~~gone~~ ||secret||");
    expect(parsed.text).toBe("Hello bold and italic under gone secret");
    expect(parsed.entities).toEqual([
      { type: "bold", offset: 6, length: 4 },
      { type: "italic", offset: 15, length: 6 },
      { type: "underline", offset: 22, length: 5 },
      { type: "strikethrough", offset: 28, length: 4 },
      { type: "spoiler", offset: 33, length: 6 },
    ]);
  });

  it("supports nested formatting with entities aligned to the plain text", () => {
    const parsed = parseRichText("**bold and *italic***");
    expect(parsed.text).toBe("bold and italic");
    expect(parsed.entities).toContainEqual({ type: "bold", offset: 0, length: 15 });
    expect(parsed.entities).toContainEqual({ type: "italic", offset: 9, length: 6 });
  });

  it("extracts fenced code blocks with a sanitized language label", () => {
    const parsed = parseRichText("before\n```ts\nconst x = 1 < 2;\n```\nafter");
    expect(parsed.text).toBe("before\nconst x = 1 < 2;\nafter");
    const pre = parsed.entities.find((e) => e.type === "pre");
    expect(pre).toEqual({ type: "pre", offset: 7, length: 16, language: "ts" });
    expect(parsed.text.slice(pre!.offset, pre!.offset + pre!.length)).toBe("const x = 1 < 2;");
  });

  it("renders inline code without interpreting nested markdown", () => {
    const parsed = parseRichText("run `a **b** c` now");
    expect(parsed.text).toBe("run a **b** c now");
    expect(parsed.entities).toEqual([{ type: "code", offset: 4, length: 9 }]);
  });

  it("auto-links http(s) URLs and trims sentence punctuation", () => {
    const parsed = parseRichText("See https://example.com/path?q=1. Also http://nova.test)");
    expect(parsed.text).toBe("See https://example.com/path?q=1. Also http://nova.test)");
    const links = parsed.entities.filter((e) => e.type === "link");
    expect(links.map((l) => parsed.text.slice(l.offset, l.offset + l.length))).toEqual([
      "https://example.com/path?q=1",
      "http://nova.test",
    ]);
    expect(links[0]!.url).toBe("https://example.com/path?q=1");
  });

  it("parses markdown links and rejects unsafe protocols", () => {
    const safe = parseRichText("[Nova](https://nova.example/docs)");
    expect(safe.text).toBe("Nova");
    expect(safe.entities).toEqual([
      { type: "link", offset: 0, length: 4, url: "https://nova.example/docs" },
    ]);

    const unsafe = parseRichText("[click](javascript:alert(1)) and [data](data:text/html,x)");
    // Unsafe links stay literal text and never produce link entities.
    expect(unsafe.text).toContain("javascript:alert(1)");
    expect(unsafe.entities.filter((e) => e.type === "link")).toEqual([]);
    expect(sanitizeLinkUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeLinkUrl("data:text/html,<script>")).toBeNull();
    expect(sanitizeLinkUrl("mailto:hello@example.com")).toBe("mailto:hello@example.com");
  });

  it("keeps raw HTML inert and preserves newlines/unicode", () => {
    const raw = "<script>alert(1)</script>\nسلام **دنیا**";
    const parsed = parseRichText(raw);
    expect(parsed.text).toBe("<script>alert(1)</script>\nسلام دنیا");
    expect(parsed.entities).toEqual([{ type: "bold", offset: 31, length: 4 }]);
  });

  it("supports escaped markers and leaves unclosed markers literal", () => {
    expect(parseRichText("\\*not italic\\* and **bold").text).toBe("*not italic* and **bold");
    expect(parseRichText("a * b").text).toBe("a * b");
    expect(parseRichText("2 * 3 * 4").entities).toEqual([]);
  });

  it("keeps snake_case and intraword markers literal", () => {
    for (const raw of [
      "needle_d56a2a_3",
      "live message_5677c1_3",
      "moderated message body_abc123_2",
      "foo_bar_baz and snake_case",
      "foo*bar*baz",
    ]) {
      const parsed = parseRichText(raw);
      expect(parsed.text).toBe(raw);
      expect(parsed.entities).toEqual([]);
    }
    // Underscore emphasis still works at word boundaries.
    const italic = parseRichText("an _italic_ word");
    expect(italic.text).toBe("an italic word");
    expect(italic.entities).toEqual([{ type: "italic", offset: 3, length: 6 }]);
  });

  it("does not allow dangerous URLs through sanitization of persisted entities", () => {
    const sanitized = sanitizeMessageEntities(
      [
        { type: "link", offset: 0, length: 4, url: "javascript:alert(1)" },
        { type: "link", offset: 0, length: 4, url: "https://ok.example" },
        { type: "bold", offset: -1, length: 2 },
        { type: "bold", offset: 0, length: 10 },
        { type: "unknown", offset: 0, length: 1 },
        { type: "pre", offset: 0, length: 4, language: "js\"><script>" },
      ],
      "text".length
    );
    expect(sanitized).toEqual([
      { type: "link", offset: 0, length: 4, url: "https://ok.example/" },
      { type: "pre", offset: 0, length: 4, language: "jsscript" },
    ]);
  });

  it("caps entity count and provides a plain-text helper", () => {
    const raw = Array.from({ length: 260 }, (_, i) => `**x${i}**`).join(" ");
    const parsed = parseRichText(raw);
    expect(parsed.entities.length).toBeLessThanOrEqual(MAX_RICH_TEXT_ENTITIES);
    expect(richTextToPlain("**hello** `world`")).toBe("hello world");
  });
});
