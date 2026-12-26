import { useState } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import type { ArtifactContent } from '../../types/kiln';

interface ArtifactPaneProps {
  artifact: ArtifactContent;
  onClose: () => void;
}

function defaultFilename(artifact: ArtifactContent): string {
  const extMap: Record<string, string> = {
    rust: 'rs',
    rs: 'rs',
    typescript: 'ts',
    ts: 'ts',
    tsx: 'tsx',
    javascript: 'js',
    js: 'js',
    jsx: 'jsx',
    python: 'py',
    py: 'py',
    json: 'json',
    html: 'html',
    css: 'css',
    sql: 'sql',
    bash: 'sh',
    sh: 'sh',
    markdown: 'md',
    md: 'md',
  };
  const ext = extMap[artifact.language.toLowerCase()] ?? 'txt';
  const base = artifact.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return `${base || 'artifact'}.${ext}`;
}

export function ArtifactPane({ artifact, onClose }: ArtifactPaneProps) {
  const [copied, setCopied] = useState(false);
  const [showSaveInput, setShowSaveInput] = useState(false);
  const [savePath, setSavePath] = useState(() => defaultFilename(artifact));
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(artifact.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setSaveError('Clipboard copy is unavailable in this environment.');
    }
  };

  const handleSave = async () => {
    setSaveError(null);
    setSaveStatus(null);
    const trimmed = savePath.trim();
    if (!trimmed) {
      setSaveError('Enter a destination file path.');
      return;
    }

    if (!isTauriRuntime()) {
      const blob = new Blob([artifact.content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = trimmed.split(/[/\\]/).pop() || defaultFilename(artifact);
      link.click();
      URL.revokeObjectURL(url);
      setSaveStatus('Downloaded artifact.');
      setShowSaveInput(false);
      return;
    }

    setSaving(true);
    try {
      await invokeCommand<void>('save_artifact_to_file', {
        path: trimmed,
        content: artifact.content,
      });
      setSaveStatus(`Saved to ${trimmed}`);
      setShowSaveInput(false);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <aside
      data-testid="artifact-pane"
      aria-label="Artifact preview"
      className="flex h-full w-[42%] min-w-[320px] max-w-[600px] shrink-0 flex-col border-l"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div
        className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <h2
            className="truncate text-xs font-semibold"
            style={{ color: 'var(--text-primary)' }}
          >
            {artifact.title}
          </h2>
          <span
            className="font-mono-telemetry shrink-0 rounded-[var(--radius-sm)] border px-1.5 py-0.5 text-[10px]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-muted)',
            }}
          >
            {artifact.language || 'text'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>

          <button
            type="button"
            onClick={() => {
              setSavePath(defaultFilename(artifact));
              setSaveError(null);
              setShowSaveInput((prev) => !prev);
            }}
            className="rounded-[var(--radius-sm)] border px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Save to File
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close artifact pane"
            className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] transition-colors hover:bg-[var(--bg-surface-hover)]"
            style={{ color: 'var(--text-secondary)' }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 14 14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <line x1="3.5" y1="3.5" x2="10.5" y2="10.5" />
              <line x1="10.5" y1="3.5" x2="3.5" y2="10.5" />
            </svg>
          </button>
        </div>
      </div>

      {showSaveInput && (
        <div
          className="flex items-center gap-2 border-b px-3.5 py-2"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <input
            type="text"
            value={savePath}
            onChange={(e) => setSavePath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                void handleSave();
              } else if (e.key === 'Escape') {
                setShowSaveInput(false);
              }
            }}
            aria-label="Destination file path"
            placeholder="C:/path/to/output.rs"
            className="font-mono-telemetry min-w-0 flex-1 rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          />
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-medium"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      )}

      {(saveStatus || saveError) && (
        <div
          role={saveError ? 'alert' : 'status'}
          className="border-b px-3.5 py-1.5 text-[11px]"
          style={{
            borderColor: 'var(--border-subtle)',
            backgroundColor: saveError ? 'var(--diff-del-bg)' : 'var(--diff-add-bg)',
            color: saveError ? 'var(--diff-del-text)' : 'var(--diff-add-text)',
          }}
        >
          {saveError ?? saveStatus}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto p-4">
        <pre
          className="font-mono-telemetry m-0 text-xs leading-relaxed whitespace-pre-wrap break-words"
          style={{ color: 'var(--text-primary)' }}
        >
          <code>{artifact.content}</code>
        </pre>
      </div>
    </aside>
  );
}
