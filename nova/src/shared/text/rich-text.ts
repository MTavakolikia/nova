/**
 * Nova rich message formatting (shared client/server, dependency-free).
 *
 * The raw composer text uses a deliberately small Markdown-like subset:
 *   **bold**  *italic*  __underline__  ~~strike~~  ||spoiler||
 *   `inline code`  ```language ... ```  [label](https://example.com)
 *   bare http(s) URLs
 *
 * The parser transforms raw text into plain `text` plus non-overlapping-safe
 * `entities` (offset/length in UTF-16 code units), mirroring Telegram's
 * offset/length model. The server persists both; the client renders entities
 * to React elements and never injects raw HTML, so untrusted message text can
 * never become executable markup.
 */

export const MESSAGE_ENTITY_TYPES = [
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "spoiler",
  "code",
  "pre",
  "link",
] as const;

export type MessageEntityType = (typeof MESSAGE_ENTITY_TYPES)[number];

export interface MessageEntity {
  type: MessageEntityType;
  offset: number;
  length: number;
  url?: string;
  language?: string;
}

export interface ParsedRichText {
  text: string;
  entities: MessageEntity[];
}

export const MAX_RICH_TEXT_ENTITIES = 200;
const MAX_DEPTH = 8;
const MAX_TEXT_LENGTH = 20000;

const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function sanitizeLinkUrl(raw: string): string | null {
  const value = raw.trim();
  if (!value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (!ALLOWED_LINK_PROTOCOLS.has(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function isMessageEntityType(value: unknown): value is MessageEntityType {
  return typeof value === "string" && (MESSAGE_ENTITY_TYPES as readonly string[]).includes(value);
}

/**
 * Validate persisted entities before returning them to clients. Stored rows
 * are already sanitized by the service, but existing/imported rows could
 * contain anything, so serialization treats them as untrusted too.
 */
export function sanitizeMessageEntities(raw: unknown, textLength: number): MessageEntity[] {
  if (!Array.isArray(raw)) return [];
  const out: MessageEntity[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Record<string, unknown>;
    if (!isMessageEntityType(candidate.type)) continue;
    const offset = candidate.offset;
    const length = candidate.length;
    if (!Number.isInteger(offset) || !Number.isInteger(length)) continue;
    const off = offset as number;
    const len = length as number;
    if (off < 0 || len <= 0 || off + len > textLength) continue;
    const entity: MessageEntity = { type: candidate.type, offset: off, length: len };
    if (candidate.type === "link") {
      const safeUrl = typeof candidate.url === "string" ? sanitizeLinkUrl(candidate.url) : null;
      if (!safeUrl) continue;
      entity.url = safeUrl;
    }
    if (candidate.type === "pre" && typeof candidate.language === "string") {
      entity.language = candidate.language.slice(0, 24).replace(/[^a-zA-Z0-9_+#.-]/g, "");
    }
    out.push(entity);
  }
  out.sort((a, b) => a.offset - b.offset || b.length - a.length);
  return out.slice(0, MAX_RICH_TEXT_ENTITIES);
}

function shiftEntities(entities: MessageEntity[], delta: number): MessageEntity[] {
  return entities.map((entity) => ({ ...entity, offset: entity.offset + delta }));
}

function pushEntity(out: ParsedRichText, entity: MessageEntity): void {
  if (out.entities.length < MAX_RICH_TEXT_ENTITIES && entity.length > 0) {
    out.entities.push(entity);
  }
}

interface Marker {
  open: string;
  close: string;
  type: Exclude<MessageEntityType, "link" | "pre" | "code">;
}

// Longest openers first so **bold** is never parsed as two italic markers.
const INLINE_MARKERS: Marker[] = [
  { open: "**", close: "**", type: "bold" },
  { open: "__", close: "__", type: "underline" },
  { open: "~~", close: "~~", type: "strikethrough" },
  { open: "||", close: "||", type: "spoiler" },
  { open: "*", close: "*", type: "italic" },
  { open: "_", close: "_", type: "italic" },
];

function findClosing(input: string, marker: string, from: number): number {
  let index = input.indexOf(marker, from);
  while (index !== -1) {
    // Count preceding backslashes: an odd number escapes the marker.
    let backslashes = 0;
    for (let i = index - 1; i >= 0 && input[i] === "\\"; i--) backslashes++;
    if (backslashes % 2 === 0) return index;
    index = input.indexOf(marker, index + 1);
  }
  return -1;
}

function matchUrl(input: string, index: number): string | null {
  const match = /^https?:\/\/[^\s<>"'`]+/i.exec(input.slice(index));
  if (!match) return null;
  let candidate = match[0];
  // Trim sentence punctuation and unmatched closing brackets from the tail.
  for (;;) {
    const last = candidate[candidate.length - 1];
    if (last && ".,;:!?".includes(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === ")" && (candidate.match(/\(/g)?.length ?? 0) < (candidate.match(/\)/g)?.length ?? 0)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    if (last === "]" && (candidate.match(/\[/g)?.length ?? 0) < (candidate.match(/\]/g)?.length ?? 0)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    break;
  }
  if (candidate.length <= 7) return null;
  return sanitizeLinkUrl(candidate) ? candidate : null;
}

function parseInline(input: string, depth: number): ParsedRichText {
  const out: ParsedRichText = { text: "", entities: [] };
  if (depth > MAX_DEPTH) {
    out.text = input;
    return out;
  }

  const appendPlain = (value: string) => {
    out.text += value;
  };

  const appendParsed = (parsed: ParsedRichText, wrap?: Omit<MessageEntity, "offset" | "length">) => {
    const offset = out.text.length;
    out.text += parsed.text;
    if (wrap && parsed.text.length > 0) {
      pushEntity(out, { ...wrap, offset, length: parsed.text.length });
    }
    for (const entity of shiftEntities(parsed.entities, offset)) pushEntity(out, entity);
  };

  let index = 0;
  while (index < input.length) {
    const char = input[index]!;

    // Backslash escape for the next character.
    if (char === "\\" && index + 1 < input.length) {
      const next = input[index + 1]!;
      if ("*_~|`[]()\\".includes(next)) {
        appendPlain(next);
        index += 2;
        continue;
      }
    }

    // Fenced code block.
    if (input.startsWith("```", index)) {
      const closing = input.indexOf("```", index + 3);
      if (closing !== -1) {
        let body = input.slice(index + 3, closing);
        let language = "";
        const newline = body.indexOf("\n");
        if (newline !== -1) {
          const firstLine = body.slice(0, newline);
          if (/^[a-zA-Z0-9_+#.-]{0,24}$/.test(firstLine.trim())) {
            language = firstLine.trim();
            body = body.slice(newline + 1);
          }
        }
        if (body.endsWith("\r\n")) body = body.slice(0, -2);
        else if (body.endsWith("\n")) body = body.slice(0, -1);
        const offset = out.text.length;
        out.text += body;
        if (body.length > 0) {
          pushEntity(out, {
            type: "pre",
            offset,
            length: body.length,
            ...(language ? { language } : {}),
          });
        }
        index = closing + 3;
        continue;
      }
    }

    // Inline code (no nested formatting).
    if (char === "`") {
      const closing = input.indexOf("`", index + 1);
      if (closing > index + 1) {
        const body = input.slice(index + 1, closing);
        const offset = out.text.length;
        out.text += body;
        pushEntity(out, { type: "code", offset, length: body.length });
        index = closing + 1;
        continue;
      }
    }

    // Markdown link [label](url) - only safe protocols become links.
    if (char === "[") {
      const closeLabel = input.indexOf("]", index + 1);
      if (closeLabel > index + 1 && input[closeLabel + 1] === "(") {
        const closeUrl = input.indexOf(")", closeLabel + 2);
        if (closeUrl > closeLabel + 2) {
          const rawUrl = input.slice(closeLabel + 2, closeUrl);
          const safeUrl = sanitizeLinkUrl(rawUrl);
          if (safeUrl) {
            const label = input.slice(index + 1, closeLabel);
            const offset = out.text.length;
            out.text += label;
            pushEntity(out, { type: "link", offset, length: label.length, url: safeUrl });
            index = closeUrl + 1;
            continue;
          }
        }
      }
    }

    // Bare URL auto-linking.
    if ((char === "h" || char === "H") && /^https?:\/\//i.test(input.slice(index))) {
      const url = matchUrl(input, index);
      if (url) {
        const safeUrl = sanitizeLinkUrl(url);
        if (safeUrl) {
          const offset = out.text.length;
          out.text += url;
          pushEntity(out, { type: "link", offset, length: url.length, url: safeUrl });
          index += url.length;
          continue;
        }
      }
    }

    // Inline paired markers with recursive nested parsing.
    let matched = false;
    for (const marker of INLINE_MARKERS) {
      if (!input.startsWith(marker.open, index)) continue;
      // Opener must not be followed by whitespace (`a * b` stays literal).
      const afterOpenChar = input[index + marker.open.length];
      if (!afterOpenChar || /\s/.test(afterOpenChar)) continue;
      // Single `_`/`*` cannot open mid-word. This keeps identifiers such as
      // `snake_case_name` and `foo*bar*baz` literal, as in CommonMark.
      if (marker.open === "_" || marker.open === "*") {
        const prevChar = index > 0 ? input[index - 1]! : "";
        if (prevChar && /[A-Za-z0-9_]/.test(prevChar)) continue;
      }
      let closing = findClosing(input, marker.close, index + marker.open.length);
      // CommonMark-style closing run: `**bold *italic***` — the first star of
      // the trailing run closes italic and the last two close bold.
      if (
        marker.open === "**" &&
        closing > 0 &&
        input[closing + 2] === "*" &&
        input.slice(index + 2, closing).includes("*")
      ) {
        closing += 1;
      }
      if (closing <= index + marker.open.length) continue;
      // Closer must not be preceded by whitespace, and single `_`/`*` cannot
      // close mid-word (e.g. `foo _bar_baz`).
      if (/\s/.test(input[closing - 1]!)) continue;
      if (marker.open === "_" || marker.open === "*") {
        const afterChar = input[closing + marker.close.length] ?? "";
        if (afterChar && /[A-Za-z0-9_]/.test(afterChar)) continue;
      }
      const innerRaw = input.slice(index + marker.open.length, closing);
      if (!innerRaw) continue;
      const nested = parseInline(innerRaw, depth + 1);
      appendParsed(nested, { type: marker.type });
      index = closing + marker.close.length;
      matched = true;
      break;
    }
    if (matched) continue;

    appendPlain(char);
    index += 1;
  }

  return out;
}

/** Parse raw composer/API content into display text + safe entities. */
export function parseRichText(raw: string): ParsedRichText {
  const input = raw.slice(0, MAX_TEXT_LENGTH);
  if (!input) return { text: "", entities: [] };
  const parsed = parseInline(input, 0);
  return {
    text: parsed.text,
    entities: sanitizeMessageEntities(parsed.entities, parsed.text.length),
  };
}

/** Convenience for previews/notifications: markdown markers removed. */
export function richTextToPlain(raw: string): string {
  return parseRichText(raw).text;
}
