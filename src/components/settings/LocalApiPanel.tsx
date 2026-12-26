import { useEffect, useState } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type { LocalApiStatus } from '../../types/kiln';

function generateLocalToken(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `kiln-${hex}`;
}

export function LocalApiPanel() {
  const localApiStatus = useAppStore((s) => s.localApiStatus);
  const setLocalApiStatus = useAppStore((s) => s.setLocalApiStatus);

  const [portDraft, setPortDraft] = useState<number>(localApiStatus.port);
  const [tokenDraft, setTokenDraft] = useState<string>(localApiStatus.token);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const status = await invokeCommand<LocalApiStatus>('local_api_status');
        if (cancelled) return;
        setLocalApiStatus(status);
        setPortDraft(status.port);
        setTokenDraft(status.token);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setLocalApiStatus]);

  const handleToggleServer = async () => {
    setError(null);
    setLoading(true);
    try {
      if (localApiStatus.running) {
        if (isTauriRuntime()) {
          const stopped = await invokeCommand<LocalApiStatus>('local_api_stop');
          setLocalApiStatus(stopped);
        } else {
          setLocalApiStatus({
            ...localApiStatus,
            running: false,
          });
        }
      } else {
        const cleanPort = Number.isFinite(portDraft) ? Math.trunc(portDraft) : 0;
        const cleanToken = tokenDraft.trim();
        if (cleanPort < 1 || cleanPort > 65535) {
          setError('Port must be between 1 and 65535.');
          return;
        }
        if (!cleanToken) {
          setError('Bearer token is required before starting the Local API server.');
          return;
        }

        if (isTauriRuntime()) {
          const started = await invokeCommand<LocalApiStatus>('local_api_start', {
            port: cleanPort,
            token: cleanToken,
          });
          setLocalApiStatus(started);
          setPortDraft(started.port);
          setTokenDraft(started.token);
        } else {
          setLocalApiStatus({
            running: true,
            port: cleanPort,
            token: cleanToken,
            baseUrl: `http://127.0.0.1:${cleanPort}/v1`,
          });
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleRegenerateToken = () => {
    setTokenDraft(generateLocalToken());
    setCopied(false);
  };

  const handleCopyToken = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(tokenDraft);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('Could not copy bearer token to clipboard.');
    }
  };

  const activeBaseUrl = `http://127.0.0.1:${localApiStatus.running ? localApiStatus.port : portDraft}/v1`;

  return (
    <div
      className="flex flex-col gap-4 rounded-[var(--radius-md)] border p-4"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Local OpenAI-Compatible API
            </h2>
            <span
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: localApiStatus.running
                  ? 'var(--diff-add-bg)'
                  : 'var(--bg-canvas)',
                borderColor: localApiStatus.running
                  ? 'var(--status-ok)'
                  : 'var(--border-subtle)',
                color: localApiStatus.running ? 'var(--status-ok)' : 'var(--text-muted)',
              }}
            >
              {localApiStatus.running ? `Running on :${localApiStatus.port}` : 'Stopped'}
            </span>
          </div>
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            Expose Kiln local models on loopback (127.0.0.1) with strict bearer token authentication.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void handleToggleServer()}
          className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
          style={{
            backgroundColor: localApiStatus.running ? 'var(--bg-canvas)' : 'var(--accent)',
            borderColor: localApiStatus.running ? 'var(--border-strong)' : 'var(--accent)',
            color: localApiStatus.running ? 'var(--text-primary)' : 'var(--accent-fg)',
          }}
        >
          {loading
            ? localApiStatus.running
              ? 'Stopping...'
              : 'Starting...'
            : localApiStatus.running
              ? 'Stop Local API'
              : 'Start Local API'}
        </button>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            borderColor: 'var(--status-err)',
            color: 'var(--diff-del-text)',
          }}
        >
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="flex flex-col gap-1">
          <label
            htmlFor="local-api-port"
            className="text-xs font-medium"
            style={{ color: 'var(--text-secondary)' }}
          >
            Local API Port
          </label>
          <input
            id="local-api-port"
            type="number"
            min={1}
            max={65535}
            disabled={localApiStatus.running || loading}
            value={portDraft}
            onChange={(e) => setPortDraft(Number(e.target.value))}
            className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs disabled:opacity-60"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          />
        </div>

        <div className="flex flex-col gap-1 sm:col-span-2">
          <label
            htmlFor="local-api-token"
            className="text-xs font-medium"
            style={{ color: 'var(--text-secondary)' }}
          >
            Bearer Token
          </label>
          <div className="flex items-center gap-1.5">
            <input
              id="local-api-token"
              type="text"
              disabled={localApiStatus.running || loading}
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              className="font-mono-telemetry min-w-0 flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="button"
              disabled={localApiStatus.running || loading}
              onClick={handleRegenerateToken}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              Rotate
            </button>
            <button
              type="button"
              onClick={() => void handleCopyToken()}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      </div>

      <div
        className="flex flex-col gap-1 rounded-[var(--radius-sm)] border px-3 py-2.5"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <span className="text-[11px] font-semibold uppercase" style={{ color: 'var(--text-muted)' }}>
          Endpoint
        </span>
        <code className="font-mono-telemetry text-xs" style={{ color: 'var(--text-primary)' }}>
          {activeBaseUrl}/models
        </code>
        <code
          className="font-mono-telemetry break-all text-[11px]"
          style={{ color: 'var(--text-secondary)' }}
        >
          curl -H &quot;Authorization: Bearer {tokenDraft}&quot; {activeBaseUrl}/models
        </code>
      </div>
    </div>
  );
}
