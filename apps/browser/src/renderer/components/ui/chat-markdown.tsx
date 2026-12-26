import React, { useMemo, useState } from 'react';
import { Check, ChevronDown, Copy, Sparkles } from 'lucide-react';

export interface ThinkingBlockProps {
  reasoning: string;
  durationMs?: number;
  isStreaming?: boolean;
  isEn?: boolean;
}

export const ThinkingBlock: React.FC<ThinkingBlockProps> = ({
  reasoning,
  durationMs,
  isStreaming = false,
  isEn = false,
}) => {
  const [open, setOpen] = useState(isStreaming);
  const seconds =
    typeof durationMs === 'number' && Number.isFinite(durationMs)
      ? `${(Math.max(100, durationMs) / 1000).toFixed(1)}s`
      : '';

  return (
    <div className={`intra-think ${open ? 'is-open' : ''} ${isStreaming ? 'is-streaming' : ''}`}>
      <button
        type="button"
        className="intra-think__toggle"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Sparkles size={11.5} className="intra-think__icon" />
        <span className="intra-think__label">
          {isStreaming
            ? isEn
              ? 'Thinking…'
              : '正在思考…'
            : isEn
              ? `Thought${seconds ? ` · ${seconds}` : ''}`
              : `已思考${seconds ? ` · ${seconds}` : ''}`}
        </span>
        <ChevronDown size={12} className={`intra-think__chev ${open ? 'is-open' : ''}`} />
      </button>
      {open && (
        <div className="intra-think__body" dir="auto">
          {reasoning}
        </div>
      )}
    </div>
  );
};

function CodeBlock({
  code,
  lang,
  isEn,
}: {
  code: string;
  lang: string;
  isEn: boolean;
}) {
  const [status, setStatus] = useState<'ready' | 'copied' | 'failed'>('ready');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
    window.setTimeout(() => setStatus('ready'), 1600);
  };

  const label = status === 'copied'
    ? isEn ? 'Copied' : '已复制'
    : status === 'failed'
      ? isEn ? 'Copy failed' : '复制失败'
      : isEn ? 'Copy' : '复制';

  return (
    <div className="intra-md-code">
      <div className="intra-md-code__head">
        <span className="intra-md-code__lang">{lang || 'text'}</span>
        <button
          type="button"
          className="intra-md-code__copy"
          onClick={handleCopy}
          aria-label={isEn ? 'Copy code' : '复制代码'}
        >
          {status === 'copied' ? <Check size={13} /> : <Copy size={13} />}
          <span aria-live="polite">{label}</span>
        </button>
      </div>
      <pre className="intra-md-code__pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function renderInline(
  text: string,
  keyPrefix: string,
  onOpenUrl?: (url: string) => void,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\((https?:\/\/[^\s)]+)\))/g;
  let lastIndex = 0;
  let tokenSeq = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${tokenSeq++}`;

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={key} className="intra-md-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(<del key={key}>{token.slice(2, -2)}</del>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    } else if (token.startsWith('[')) {
      const labelEnd = token.indexOf('](');
      const label = token.slice(1, labelEnd);
      const href = token.slice(labelEnd + 2, -1);
      if (isSafeHttpUrl(href)) {
        nodes.push(
          <button
            key={key}
            type="button"
            className="intra-md-link"
            title={href}
            onClick={() => {
              if (onOpenUrl) onOpenUrl(href);
              else window.open(href, '_blank', 'noopener,noreferrer');
            }}
          >
            {label}
          </button>,
        );
      } else {
        nodes.push(label);
      }
    } else {
      nodes.push(token);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'hr' }
  | { type: 'quote'; lines: string[] }
  | { type: 'ul'; items: string[] }
  | { type: 'ol'; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'p'; text: string };

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

function parseMarkdownBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block (tolerates unclosed fence during streaming)
    const fenceMatch = /^```([^\s`]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    // Heading
    const hMatch = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (hMatch) {
      blocks.push({ type: 'heading', level: hMatch[1]!.length, text: hMatch[2]! });
      i += 1;
      continue;
    }

    // GFM pipe table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1]!)
    ) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim().includes('|')) {
        rows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({ type: 'quote', lines: quoteLines });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.trim().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (join contiguous plain lines)
    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length) {
      const next = lines[i]!;
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        /^```/.test(nextTrim) ||
        /^#{1,4}\s+/.test(nextTrim) ||
        /^(?:---|\*\*\*|___)\s*$/.test(nextTrim) ||
        nextTrim.startsWith('>') ||
        /^[-*+]\s+/.test(nextTrim) ||
        /^\d+\.\s+/.test(nextTrim) ||
        (next.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!))
      ) {
        break;
      }
      paraLines.push(next);
      i += 1;
    }
    blocks.push({ type: 'p', text: paraLines.join('\n') });
  }

  return blocks;
}

export interface ChatMarkdownProps {
  text: string;
  isEn?: boolean;
  onOpenUrl?: (url: string) => void;
}

/**
 * Pure, XSS-safe Markdown renderer (zero dangerouslySetInnerHTML).
 * Handles streaming unclosed code fences, GFM tables, lists, blockquotes, inline styles, and safe http(s) links.
 */
export const ChatMarkdown: React.FC<ChatMarkdownProps> = ({ text, isEn = false, onOpenUrl }) => {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);

  return (
    <div className="intra-md" dir="auto">
      {blocks.map((block, idx) => {
        const key = `b-${idx}`;
        switch (block.type) {
          case 'code':
            return <CodeBlock key={key} code={block.code} lang={block.lang} isEn={isEn} />;
          case 'heading': {
            const Tag = `h${Math.min(4, Math.max(1, block.level))}` as 'h1' | 'h2' | 'h3' | 'h4';
            return (
              <Tag key={key} className={`intra-md-h intra-md-h${block.level}`}>
                {renderInline(block.text, key, onOpenUrl)}
              </Tag>
            );
          }
          case 'hr':
            return <hr key={key} className="intra-md-hr" />;
          case 'quote':
            return (
              <blockquote key={key} className="intra-md-quote">
                {block.lines.map((line, li) => (
                  <p key={`${key}-q-${li}`}>{renderInline(line, `${key}-q-${li}`, onOpenUrl)}</p>
                ))}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={key} className="intra-md-list">
                {block.items.map((item, li) => (
                  <li key={`${key}-u-${li}`}>{renderInline(item, `${key}-u-${li}`, onOpenUrl)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={key} className="intra-md-list intra-md-ol">
                {block.items.map((item, li) => (
                  <li key={`${key}-o-${li}`}>{renderInline(item, `${key}-o-${li}`, onOpenUrl)}</li>
                ))}
              </ol>
            );
          case 'table':
            return (
              <div key={key} className="intra-md-table-wrap">
                <table className="intra-md-table">
                  <thead>
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th key={`${key}-th-${hi}`}>{renderInline(h, `${key}-th-${hi}`, onOpenUrl)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={`${key}-tr-${ri}`}>
                        {block.headers.map((_h, ci) => (
                          <td key={`${key}-td-${ri}-${ci}`}>
                            {renderInline(row[ci] ?? '', `${key}-td-${ri}-${ci}`, onOpenUrl)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'p':
            return (
              <p key={key} className="intra-md-p">
                {renderInline(block.text, key, onOpenUrl)}
              </p>
            );
        }
      })}
    </div>
  );
};
