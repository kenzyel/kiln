import { useState } from 'react';
import type { PermissionRequestItem } from '../../types/kiln';

export interface PermissionCardProps {
  request: PermissionRequestItem;
  status: 'pending' | 'approved' | 'rejected';
  dirtyWarning?: string | null;
  onApproveAll: (request: PermissionRequestItem) => Promise<void> | void;
  onReject: (request: PermissionRequestItem) => Promise<void> | void;
  onReviewDiff?: (request: PermissionRequestItem) => void;
}

export function PermissionCard({
  request,
  status,
  dirtyWarning,
  onApproveAll,
  onReject,
  onReviewDiff,
}: PermissionCardProps) {
  const [submitting, setSubmitting] = useState(false);
  const isEditTool =
    (request.toolName === 'propose_edit' || request.toolName === 'create_file') &&
    request.filePath !== null;

  const commandText =
    request.toolName === 'run_command' && typeof request.arguments?.command === 'string'
      ? request.arguments.command
      : null;

  const isStudioMediaTool =
    request.toolName === 'generate_image' || request.toolName === 'generate_video';
  const mediaPrompt =
    isStudioMediaTool && typeof request.arguments?.prompt === 'string'
      ? request.arguments.prompt
      : null;

  const isWebUrlTool =
    request.toolName === 'open_url' || request.toolName === 'fetch_webpage';
  const webUrl =
    isWebUrlTool && typeof request.arguments?.url === 'string'
      ? request.arguments.url
      : null;

  const handleApprove = async () => {
    setSubmitting(true);
    try {
      await onApproveAll(request);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    setSubmitting(true);
    try {
      await onReject(request);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <article
      data-testid={`permission-card-${request.requestId}`}
      className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-3"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: status === 'pending' ? 'var(--accent)' : 'var(--border-subtle)',
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span
              className="font-mono-telemetry rounded px-1.5 py-0.5 text-[10px] font-semibold"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              {request.toolName}
            </span>
            <span className={'truncate text-xs font-semibold'} style={{ color: 'var(--text-primary)' }}>
              {request.description}
            </span>
          </div>

          {request.filePath && (
            <p
              className="font-mono-telemetry mt-1 truncate text-[11px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {request.filePath}
              {request.hunks ? ` (${request.hunks.length} hunks)` : ''}
            </p>
          )}

          {commandText && (
            <pre
              className="font-mono-telemetry mt-1.5 overflow-x-auto rounded-[var(--radius-sm)] border px-2 py-1 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              $ {commandText}
            </pre>
          )}

          {mediaPrompt && (
            <div
              className="mt-1.5 flex flex-col gap-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <p className="leading-snug">{mediaPrompt}</p>
              <p className="font-mono-telemetry text-[10px]" style={{ color: 'var(--text-secondary)' }}>
                {request.toolName === 'generate_video'
                  ? `frames: ${String(request.arguments?.frames ?? 32)} | fps: ${String(request.arguments?.fps ?? 8)}`
                  : `size: ${String(request.arguments?.width ?? 1024)}x${String(request.arguments?.height ?? 1024)} | steps: ${String(request.arguments?.steps ?? 20)}`}
                {typeof request.arguments?.negative_prompt === 'string' &&
                request.arguments.negative_prompt.trim()
                  ? ` | negative: ${request.arguments.negative_prompt.trim()}`
                  : ''}
              </p>
            </div>
          )}

          {webUrl && (
            <div
              className="mt-1.5 flex flex-col gap-0.5 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <span className="text-[10px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                {request.toolName === 'open_url' ? 'Open in browser:' : 'Read webpage:'}
              </span>
              <span className="font-mono-telemetry break-all text-[11px]">{webUrl}</span>
            </div>
          )}
        </div>

        <span
          className="shrink-0 rounded-[var(--radius-sm)] px-2 py-0.5 text-[11px] font-medium"
          style={{
            backgroundColor:
              status === 'approved'
                ? 'var(--diff-add-bg)'
                : status === 'rejected'
                  ? 'var(--diff-del-bg)'
                  : 'var(--bg-canvas)',
            color:
              status === 'approved'
                ? 'var(--diff-add-text)'
                : status === 'rejected'
                  ? 'var(--diff-del-text)'
                  : 'var(--text-secondary)',
          }}
        >
          {status === 'approved'
            ? 'Approved'
            : status === 'rejected'
              ? 'Rejected'
              : 'Pending'}
        </span>
      </div>

      {dirtyWarning && (
        <p
          role="alert"
          className="rounded-[var(--radius-sm)] px-2 py-1 text-[11px]"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            color: 'var(--diff-del-text)',
          }}
        >
          {dirtyWarning}
        </p>
      )}

      {status === 'pending' && (
        <div className="flex flex-wrap items-center gap-1.5">
          {isEditTool && onReviewDiff && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => onReviewDiff(request)}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              Review Diff
            </button>
          )}

          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleApprove()}
            className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold transition-colors disabled:opacity-50"
            style={{
              backgroundColor: 'var(--accent)',
              color: 'var(--accent-fg)',
            }}
          >
            {isEditTool ? 'Approve All' : 'Approve'}
          </button>

          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleReject()}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--status-err)',
            }}
          >
            {'Reject'}
          </button>
        </div>
      )}
    </article>
  );
}
