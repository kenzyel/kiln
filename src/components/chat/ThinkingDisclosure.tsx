import { useState } from 'react';

interface ThinkingDisclosureProps {
  thinking: string;
  isStreaming?: boolean;
}

export function ThinkingDisclosure({
  thinking,
  isStreaming = false,
}: ThinkingDisclosureProps) {
  const [expanded, setExpanded] = useState(false);

  if (!thinking.trim() && !isStreaming) {
    return null;
  }

  return (
    <div
      className="mb-3 rounded-[var(--radius-sm)] border"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
        style={{ color: 'var(--text-secondary)' }}
      >
        <span className="flex items-center gap-2">
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{
              transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)',
              transition: 'transform var(--motion-fast)',
            }}
          >
            <polyline points="4 2.5 8 6 4 9.5" />
          </svg>
          <span>{isStreaming ? 'Thinking...' : 'Thinking'}</span>
        </span>
        <span
          className="font-mono-telemetry text-[10px]"
          style={{ color: 'var(--text-muted)' }}
        >
          {expanded ? 'Hide' : 'Show'}
        </span>
      </button>

      {expanded && (
        <div
          className="border-t px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap"
          style={{
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-secondary)',
          }}
        >
          {thinking || 'Reasoning in progress...'}
        </div>
      )}
    </div>
  );
}
