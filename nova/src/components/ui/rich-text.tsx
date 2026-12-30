"use client";

import { Fragment, type ReactNode } from "react";
import {
  sanitizeMessageEntities,
  type MessageEntity,
} from "@/shared/text/rich-text";
import { cn } from "@/lib/utils";

/**
 * Renders server-persisted message entities as React elements.
 * No raw HTML is ever injected; links are restricted to safe protocols by
 * `sanitizeMessageEntities` and always open with noopener/noreferrer/nofollow.
 */
export function RichText({
  text,
  entities,
  className,
}: {
  text: string;
  entities?: MessageEntity[] | null;
  className?: string;
}) {
  const safe = sanitizeMessageEntities(entities, text.length);
  if (safe.length === 0) {
    return <span className={cn("whitespace-pre-wrap break-words", className)}>{text}</span>;
  }

  const boundaries = new Set<number>([0, text.length]);
  for (const entity of safe) {
    boundaries.add(entity.offset);
    boundaries.add(entity.offset + entity.length);
  }
  const points = [...boundaries].sort((a, b) => a - b);
  const nodes: ReactNode[] = [];

  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i]!;
    const end = points[i + 1]!;
    if (end <= start) continue;
    const slice = text.slice(start, end);
    const active = safe.filter((entity) => entity.offset <= start && entity.offset + entity.length >= end);
    nodes.push(
      <Fragment key={`${start}-${end}`}>{renderActive(slice, active, `${start}-${end}`)}</Fragment>
    );
  }

  return <span className={cn("break-words", className)}>{nodes}</span>;
}

const TYPE_ORDER: Record<string, number> = {
  link: 0,
  bold: 1,
  italic: 2,
  underline: 3,
  strikethrough: 4,
  spoiler: 5,
  code: 6,
  pre: 7,
};

function renderActive(text: string, active: MessageEntity[], keyPrefix: string): ReactNode {
  // Innermost wrappers first; pre/code are rendered without nested formatting.
  const ordered = [...active].sort((a, b) => (TYPE_ORDER[b.type] ?? 9) - (TYPE_ORDER[a.type] ?? 9));
  let node: ReactNode = text;
  let key = 0;

  for (const entity of ordered) {
    const k = `${keyPrefix}-${entity.type}-${key++}`;
    switch (entity.type) {
      case "bold":
        node = <strong key={k}>{node}</strong>;
        break;
      case "italic":
        node = <em key={k}>{node}</em>;
        break;
      case "underline":
        node = <u key={k}>{node}</u>;
        break;
      case "strikethrough":
        node = <s key={k}>{node}</s>;
        break;
      case "spoiler":
        node = (
          <span key={k} tabIndex={0} className="rich-spoiler" title="Spoiler — focus or hover to reveal">
            {node}
          </span>
        );
        break;
      case "code":
        node = (
          <code key={k} className="rounded bg-black/5 px-1 py-0.5 font-mono text-[0.85em] dark:bg-white/10">
            {node}
          </code>
        );
        break;
      case "pre":
        return (
          <pre
            key={`${keyPrefix}-pre`}
            className="nova-scroll my-1 overflow-x-auto rounded-lg bg-tertiary p-2 text-xs"
            data-language={entity.language || undefined}
          >
            <code>{text}</code>
          </pre>
        );
      case "link":
        node = (
          <a
            key={k}
            href={entity.url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="text-accent underline underline-offset-2 break-all"
            onClick={(event) => event.stopPropagation()}
          >
            {node}
          </a>
        );
        break;
      default:
        break;
    }
  }
  return node;
}
