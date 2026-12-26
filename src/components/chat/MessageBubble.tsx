import { useState, type ReactNode } from 'react';
import type { ArtifactContent, MessageRecord } from '../../types/kiln';
import { ThinkingDisclosure } from './ThinkingDisclosure';

interface MessageBubbleProps {
  message: MessageRecord;
  isStreaming?: boolean;
  showThinking?: boolean;
  onOpenArtifact: (artifact: ArtifactContent) => void;
  onFork?: (messageId: string) => void;
  forkDisabled?: boolean;
}

type ContentSegment =
  | { type: 'text'; text: string }
  | { type: 'code'; language: string; code: string };

function parseContentSegments(raw: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  const fenceRegex = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = fenceRegex.exec(raw);

  while (match !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', text: raw.slice(lastIndex, match.index) });
    }
    segments.push({
      type: 'code',
      language: match[1]?.trim() || 'text',
      code: match[2].replace(/\r?\n$/, ''),
    });
    lastIndex = match.index + match[0].length;
    match = fenceRegex.exec(raw);
  }

  if (lastIndex < raw.length) {
    segments.push({ type: 'text', text: raw.slice(lastIndex) });
  }

  return segments;
}

function renderInlineMarkdown(line: string, keyPrefix: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = tokenRegex.exec(line);
  let idx = 0;

  while (match !== null) {
    if (match.index > lastIndex) {
      parts.push(line.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={`${keyPrefix}-code-${idx}`}
          className="font-mono-telemetry rounded px-1 py-0.5 text-[12px]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            color: 'var(--text-primary)',
          }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={`${keyPrefix}-strong-${idx}`} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    }
    lastIndex = match.index + token.length;
    idx += 1;
    match = tokenRegex.exec(line);
  }

  if (lastIndex < line.length) {
    parts.push(line.slice(lastIndex));
  }

  return parts;
}

function renderProseBlock(text: string, keyPrefix: string): ReactNode {
  const lines = text.split(/\r?\n/);
  return (
    <div key={keyPrefix} className="flex flex-col gap-1.5">
      {lines.map((line, i) => {
        const trimmed = line.trim();
        if (!trimmed) {
          return <div key={`${keyPrefix}-sp-${i}`} className="h-1.5" />;
        }
        if (trimmed.startsWith('### ')) {
          return (
            <h4
              key={`${keyPrefix}-h3-${i}`}
              className="mt-1 text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {renderInlineMarkdown(trimmed.slice(4), `${keyPrefix}-h3-${i}`)}
            </h4>
          );
        }
        if (trimmed.startsWith('## ')) {
          return (
            <h3
              key={`${keyPrefix}-h2-${i}`}
              className="mt-1.5 text-base font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {renderInlineMarkdown(trimmed.slice(3), `${keyPrefix}-h2-${i}`)}
            </h3>
          );
        }
        if (trimmed.startsWith('# ')) {
          return (
            <h2
              key={`${keyPrefix}-h1-${i}`}
              className="mt-1.5 text-lg font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {renderInlineMarkdown(trimmed.slice(2), `${keyPrefix}-h1-${i}`)}
            </h2>
          );
        }
        if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
          return (
            <div key={`${keyPrefix}-li-${i}`} className="flex gap-2 pl-2">
              <span aria-hidden="true" style={{ color: 'var(--text-muted)' }}>
                •
              </span>
              <span>{renderInlineMarkdown(trimmed.slice(2), `${keyPrefix}-li-${i}`)}</span>
            </div>
          );
        }
        return (
          <p key={`${keyPrefix}-p-${i}`} className="m-0">
            {renderInlineMarkdown(line, `${keyPrefix}-p-${i}`)}
          </p>
        );
      })}
    </div>
  );
}

function parseAttachedImages(attachmentsJson?: string | null): string[] {
  if (!attachmentsJson) return [];
  try {
    const parsed = JSON.parse(attachmentsJson) as { images?: unknown };
    if (Array.isArray(parsed.images)) {
      return parsed.images.filter((item): item is string => typeof item === 'string');
    }
  } catch {
    // Ignore malformed attachment metadata.
  }
  return [];
}

function CodeBlockCard({
  language,
  code,
  onOpenArtifact,
}: {
  language: string;
  code: string;
  onOpenArtifact: (artifact: ArtifactContent) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore clipboard unavailability.
    }
  };

  return (
    <div
      className="my-2.5 overflow-hidden rounded-[var(--radius-md)] border"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div
        className="flex items-center justify-between border-b px-3 py-1.5"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <span
          className="font-mono-telemetry text-[11px]"
          style={{ color: 'var(--text-muted)' }}
        >
          {language}
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            type="button"
            onClick={() =>
              onOpenArtifact({
                title: `${language.toUpperCase()} Snippet`,
                language,
                content: code,
              })
            }
            className="rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--accent-link)',
            }}
          >
            Open in Artifact
          </button>
        </div>
      </div>
      <pre
        className="font-mono-telemetry m-0 overflow-x-auto p-3 text-xs leading-relaxed"
        style={{ color: 'var(--text-primary)' }}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MessageBubble({
  message,
  isStreaming = false,
  showThinking = true,
  onOpenArtifact,
  onFork,
  forkDisabled = false,
}: MessageBubbleProps) {
  const [copiedMsg, setCopiedMsg] = useState(false);
  const isUser = message.role === 'user';
  const canFork =
    !isStreaming &&
    Boolean(onFork) &&
    !message.id.startsWith('pending-') &&
    (message.role === 'user' || message.role === 'assistant');
  const attachedImages = parseAttachedImages(message.attachmentsJson);
  const segments = parseContentSegments(message.content);
  const isStructuredDoc =
    !isUser &&
    !isStreaming &&
    (message.content.includes('\n## ') || message.content.length >= 400);

  const handleCopyMessage = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopiedMsg(true);
      window.setTimeout(() => setCopiedMsg(false), 1600);
    } catch {
      // Ignore clipboard unavailability.
    }
  };

  if (isUser) {
    return (
      <article className="flex flex-col items-end gap-1.5">
        <div
          className="max-w-[85%] rounded-[var(--radius-md)] border px-4 py-3 text-sm leading-[1.6]"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          {attachedImages.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {attachedImages.map((src, idx) => (
                <img
                  key={`${message.id}-img-${idx}`}
                  src={src}
                  alt={`Attached image ${idx + 1}`}
                  className="h-20 w-20 rounded-[var(--radius-sm)] border object-cover"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
              ))}
            </div>
          )}
          <div className="whitespace-pre-wrap">{message.content}</div>
        </div>
        {canFork && (
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={forkDisabled}
              aria-label="Fork conversation from this message"
              title="Fork from here"
              onClick={() => onFork?.(message.id)}
              className="rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
              style={{ color: 'var(--text-muted)' }}
            >
              Fork
            </button>
          </div>
        )}
      </article>
    );
  }

  return (
    <article className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span
          className="text-[11px] font-semibold tracking-wide uppercase"
          style={{ color: 'var(--text-muted)' }}
        >
          Kiln
        </span>
        {message.tokensPerSec != null && (
          <span
            className="font-mono-telemetry text-[10px]"
            style={{ color: 'var(--text-muted)' }}
          >
            {message.tokensPerSec.toFixed(1)} tok/s
          </span>
        )}
      </div>

      {showThinking && message.thinking && (
        <ThinkingDisclosure thinking={message.thinking} isStreaming={isStreaming} />
      )}

      <div
        className="text-[15px] leading-[1.6]"
        style={{ color: 'var(--text-primary)' }}
      >
        {segments.map((seg, idx) =>
          seg.type === 'code' ? (
            <CodeBlockCard
              key={`${message.id}-code-${idx}`}
              language={seg.language}
              code={seg.code}
              onOpenArtifact={onOpenArtifact}
            />
          ) : (
            renderProseBlock(seg.text, `${message.id}-txt-${idx}`)
          ),
        )}
      </div>

      {!isStreaming && (message.content.trim().length > 0 || canFork) && (
        <div className="mt-1 flex items-center gap-2">
          {message.content.trim().length > 0 && (
            <button
              type="button"
              onClick={() => void handleCopyMessage()}
              className="rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              {copiedMsg ? 'Copied' : 'Copy response'}
            </button>
          )}
          {canFork && (
            <button
              type="button"
              disabled={forkDisabled}
              aria-label="Fork conversation from this message"
              title="Fork from here"
              onClick={() => onFork?.(message.id)}
              className="rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
              style={{ color: 'var(--text-muted)' }}
            >
              Fork
            </button>
          )}
          {isStructuredDoc && (
            <button
              type="button"
              onClick={() =>
                onOpenArtifact({
                  title: 'Markdown Response',
                  language: 'markdown',
                  content: message.content,
                })
              }
              className="rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{ color: 'var(--accent-link)' }}
            >
              Open response in Artifact
            </button>
          )}
        </div>
      )}
    </article>
  );
}
