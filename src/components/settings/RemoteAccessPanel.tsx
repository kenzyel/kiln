import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import type {
  RemoteAccessStatus,
  RemoteCapability,
  RemotePermissionsConfig,
  RemotePreferences,
} from '../../types/kiln';
import { SpeechSettingsCard } from './SpeechSettingsCard';

const DEFAULT_STATUS: RemoteAccessStatus = {
  running: false,
  port: 11435,
  lanUrl: 'http://127.0.0.1:11435',
  tunnelUrl: null,
  tunnelRunning: false,
  cloudflaredAvailable: false,
  passcode: '',
  connectedDevices: [],
};

const DEFAULT_PERMISSIONS: RemotePermissionsConfig = {
  filesystemAccess: false,
  downloadsAndInstalls: false,
  processControl: false,
  shellAndCodeExecution: false,
  createMedia: false,
};

const DEFAULT_PREFERENCES: RemotePreferences = {
  phoneTabName: 'Kiln Remote',
  shareNewChatsWithPhones: false,
  permissions: DEFAULT_PERMISSIONS,
  defaultPhoneCapabilities: ['chat'],
};

const PERMISSION_ITEMS: {
  key: keyof RemotePermissionsConfig;
  label: string;
  description: string;
  highRisk?: boolean;
}[] = [
  {
    key: 'filesystemAccess',
    label: 'Filesystem Access',
    description: 'Allow paired phones to inspect or read files inside your workspace.',
  },
  {
    key: 'downloadsAndInstalls',
    label: 'Downloads & Installs',
    description: 'Allow paired phones to download local models or install runtimes.',
  },
  {
    key: 'processControl',
    label: 'Process Control',
    description: 'Allow paired phones to start or stop local engines and background watchers.',
  },
  {
    key: 'shellAndCodeExecution',
    label: 'Shell & Code Execution',
    description: 'Risky, leave OFF unless you trust the network.',
    highRisk: true,
  },
  {
    key: 'createMedia',
    label: 'Create',
    description: 'Allow paired phones to generate images and videos in Studio.',
  },
];

const CAPABILITY_OPTIONS: { id: RemoteCapability; label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'webTools', label: 'Web tools' },
  { id: 'files', label: 'Files' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'create', label: 'Create' },
];

function isValidRemotePreferences(value: unknown): value is RemotePreferences {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Partial<RemotePreferences>;
  return (
    typeof obj.phoneTabName === 'string' &&
    typeof obj.shareNewChatsWithPhones === 'boolean' &&
    typeof obj.permissions === 'object' &&
    obj.permissions !== null &&
    Array.isArray(obj.defaultPhoneCapabilities)
  );
}

function formatPairedTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return 'Just now';
  }
}

export function RemoteAccessPanel() {
  const [status, setStatus] = useState<RemoteAccessStatus>(DEFAULT_STATUS);
  const [portDraft, setPortDraft] = useState<number>(DEFAULT_STATUS.port);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<RemotePreferences>(DEFAULT_PREFERENCES);
  const [prefsBusy, setPrefsBusy] = useState(false);
  const [prefsSaved, setPrefsSaved] = useState<string | null>(null);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const prefsSavedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    void (async () => {
      try {
        const [next, loadedPrefs] = await Promise.all([
          invokeCommand<RemoteAccessStatus>('remote_get_status'),
          invokeCommand<RemotePreferences>('remote_get_preferences').catch(() => null),
        ]);
        if (cancelled) return;
        setStatus(next);
        setPortDraft(next.port);
        if (isValidRemotePreferences(loadedPrefs)) {
          setPrefs({
            ...DEFAULT_PREFERENCES,
            ...loadedPrefs,
            permissions: {
              ...DEFAULT_PERMISSIONS,
              ...loadedPrefs.permissions,
            },
          });
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
      if (prefsSavedTimerRef.current !== null) {
        window.clearTimeout(prefsSavedTimerRef.current);
      }
    };
  }, []);

  const activeUrl =
    status.tunnelRunning && status.tunnelUrl ? status.tunnelUrl : status.lanUrl;

  useEffect(() => {
    if (!status.running || !activeUrl) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    const qrPayload = status.passcode
      ? `${activeUrl.replace(/\/$/, '')}/?code=${status.passcode}`
      : activeUrl;
    void QRCode.toDataURL(qrPayload, {
      width: 160,
      margin: 2,
      color: {
        dark: '#181715',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [activeUrl, status.passcode, status.running]);

  const handleToggleServer = async () => {
    setError(null);
    setBusy(true);
    try {
      if (status.running) {
        if (isTauriRuntime()) {
          const stopped = await invokeCommand<RemoteAccessStatus>('remote_stop');
          setStatus(stopped);
        } else {
          setStatus((prev) => ({
            ...prev,
            running: false,
            tunnelRunning: false,
            tunnelUrl: null,
            passcode: '',
            connectedDevices: [],
          }));
        }
      } else {
        const cleanPort = Number.isFinite(portDraft) ? Math.trunc(portDraft) : 0;
        if (cleanPort < 1 || cleanPort > 65535) {
          setError('Port must be between 1 and 65535.');
          return;
        }
        if (isTauriRuntime()) {
          const started = await invokeCommand<RemoteAccessStatus>('remote_start', {
            port: cleanPort,
          });
          setStatus(started);
          setPortDraft(started.port);
        } else {
          setStatus({
            ...DEFAULT_STATUS,
            running: true,
            port: cleanPort,
            lanUrl: `http://192.168.1.42:${cleanPort}`,
            passcode: '482913',
          });
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRotatePasscode = async () => {
    setError(null);
    setRotating(true);
    try {
      if (isTauriRuntime()) {
        const updated = await invokeCommand<RemoteAccessStatus>('remote_rotate_passcode', {
          revokeExisting: false,
        });
        setStatus(updated);
      } else {
        const nextCode = String(Math.floor(100000 + Math.random() * 900000));
        setStatus((prev) => ({ ...prev, passcode: nextCode }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRotating(false);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    setError(null);
    setRevokingId(deviceId);
    try {
      if (isTauriRuntime()) {
        const updated = await invokeCommand<RemoteAccessStatus>('remote_revoke_device', {
          deviceId,
        });
        setStatus(updated);
      } else {
        setStatus((prev) => ({
          ...prev,
          connectedDevices: prev.connectedDevices.filter((d) => d.id !== deviceId),
        }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRevokingId(null);
    }
  };

  const handleToggleTunnel = async () => {
    setError(null);
    setTunnelBusy(true);
    try {
      if (status.tunnelRunning) {
        if (isTauriRuntime()) {
          const updated = await invokeCommand<RemoteAccessStatus>('remote_stop_tunnel');
          setStatus(updated);
        } else {
          setStatus((prev) => ({ ...prev, tunnelRunning: false, tunnelUrl: null }));
        }
      } else {
        if (isTauriRuntime()) {
          const updated = await invokeCommand<RemoteAccessStatus>('remote_start_tunnel');
          setStatus(updated);
        } else {
          setError(
            'cloudflared is not installed. Install Cloudflare Tunnel (cloudflared) to enable remote access outside home Wi-Fi.',
          );
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleCopyUrl = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(activeUrl);
      }
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setError('Could not copy remote URL to clipboard.');
    }
  };

  const persistPreferences = async (next: RemotePreferences) => {
    setPrefs(next);
    setPrefsError(null);
    setPrefsBusy(true);
    try {
      if (isTauriRuntime()) {
        const saved = await invokeCommand<RemotePreferences>('remote_save_preferences', {
          prefs: next,
        });
        if (isValidRemotePreferences(saved)) {
          setPrefs({
            ...DEFAULT_PREFERENCES,
            ...saved,
            permissions: {
              ...DEFAULT_PERMISSIONS,
              ...saved.permissions,
            },
          });
        }
      }
      setPrefsSaved('Saved');
      if (prefsSavedTimerRef.current !== null) {
        window.clearTimeout(prefsSavedTimerRef.current);
      }
      prefsSavedTimerRef.current = window.setTimeout(() => setPrefsSaved(null), 1800);
    } catch (err) {
      setPrefsError(err instanceof Error ? err.message : String(err));
    } finally {
      setPrefsBusy(false);
    }
  };

  const handleTogglePermission = (key: keyof RemotePermissionsConfig) => {
    const next: RemotePreferences = {
      ...prefs,
      permissions: {
        ...prefs.permissions,
        [key]: !prefs.permissions[key],
      },
    };
    void persistPreferences(next);
  };

  const handleToggleCapability = (cap: RemoteCapability) => {
    const exists = prefs.defaultPhoneCapabilities.includes(cap);
    const nextCaps = exists
      ? prefs.defaultPhoneCapabilities.filter((c) => c !== cap)
      : [...prefs.defaultPhoneCapabilities, cap];
    void persistPreferences({
      ...prefs,
      defaultPhoneCapabilities: nextCaps,
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <SpeechSettingsCard />

      <div
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Phone Remote Access
              </h2>
              <span
                className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor: status.running ? 'var(--diff-add-bg)' : 'var(--bg-canvas)',
                  borderColor: status.running ? 'var(--status-ok)' : 'var(--border-subtle)',
                  color: status.running ? 'var(--status-ok)' : 'var(--text-muted)',
                }}
              >
                {status.running ? `Active on :${status.port}` : 'Off'}
              </span>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Disabled by default. LAN mode stays strictly on your home Wi-Fi network. Enable the
              optional Cloudflare Tunnel only when you need access away from home.
            </p>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleToggleServer()}
            className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
            style={{
              backgroundColor: status.running ? 'var(--bg-canvas)' : 'var(--accent)',
              borderColor: status.running ? 'var(--border-strong)' : 'var(--accent)',
              color: status.running ? 'var(--text-primary)' : 'var(--accent-fg)',
            }}
          >
            {busy
              ? status.running
                ? 'Stopping...'
                : 'Starting...'
              : status.running
                ? 'Disable Remote Access'
                : 'Enable Remote Access'}
          </button>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="remote-access-port"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Remote Port
            </label>
            <input
              id="remote-access-port"
              type="number"
              min={1}
              max={65535}
              disabled={status.running || busy}
              value={portDraft}
              onChange={(e) => setPortDraft(Number(e.target.value))}
              className="font-mono-telemetry w-32 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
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
      </div>

      {status.running && (
        <>
          <div
            className="flex flex-col gap-4 rounded-[var(--radius-md)] border p-4 sm:flex-row sm:items-center"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div
              className="flex h-[176px] w-[176px] shrink-0 items-center justify-center rounded-[var(--radius-sm)] border p-2"
              style={{
                backgroundColor: '#FFFFFF',
                borderColor: 'var(--border-subtle)',
              }}
            >
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  width={160}
                  height={160}
                  alt="Scan to open Kiln Remote on your phone"
                  className="block h-[160px] w-[160px]"
                />
              ) : (
                <span className="text-[11px]" style={{ color: '#5E5850' }}>
                  Generating QR...
                </span>
              )}
            </div>

            <div className="flex min-w-0 flex-1 flex-col gap-3">
              <div className="flex flex-col gap-1">
                <span
                  className="text-[11px] font-semibold uppercase"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {status.tunnelRunning ? 'Cloudflare Tunnel URL' : 'Home Wi-Fi (LAN) URL'}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <code
                    data-testid="remote-active-url"
                    className="font-mono-telemetry min-w-0 flex-1 truncate rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {activeUrl}
                  </code>
                  <button
                    type="button"
                    onClick={() => void handleCopyUrl()}
                    className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {copiedUrl ? 'Copied' : 'Copy URL'}
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <span
                  className="text-[11px] font-semibold uppercase"
                  style={{ color: 'var(--text-muted)' }}
                >
                  6-Digit Pairing Passcode
                </span>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    data-testid="remote-passcode"
                    className="font-mono-telemetry rounded-[var(--radius-sm)] border px-3 py-1.5 text-xl font-bold tracking-[0.22em]"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {status.passcode}
                  </span>
                  <button
                    type="button"
                    disabled={rotating}
                    onClick={() => void handleRotatePasscode()}
                    className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {rotating ? 'Rotating...' : 'New Passcode'}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    Cloudflare Tunnel (Away from home)
                  </h3>
                  <span
                    className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px]"
                    style={{
                      backgroundColor: status.tunnelRunning
                        ? 'var(--diff-add-bg)'
                        : 'var(--bg-canvas)',
                      borderColor: status.tunnelRunning
                        ? 'var(--status-ok)'
                        : 'var(--border-subtle)',
                      color: status.tunnelRunning ? 'var(--status-ok)' : 'var(--text-muted)',
                    }}
                  >
                    {status.tunnelRunning
                      ? 'Tunnel Active'
                      : status.cloudflaredAvailable
                        ? 'Ready'
                        : 'cloudflared not found'}
                  </span>
                </div>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Optional encrypted quick tunnel via cloudflared so you can reach Kiln outside
                  your local network.
                </p>
              </div>

              <button
                type="button"
                disabled={tunnelBusy}
                onClick={() => void handleToggleTunnel()}
                className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {tunnelBusy
                  ? status.tunnelRunning
                    ? 'Stopping Tunnel...'
                    : 'Starting Tunnel...'
                  : status.tunnelRunning
                    ? 'Stop Tunnel'
                    : 'Start Tunnel'}
              </button>
            </div>
          </div>

          <div
            className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Connected Devices ({status.connectedDevices.length})
            </h3>

            {status.connectedDevices.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                No phones paired yet. Scan the QR code and enter the 6-digit passcode.
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {status.connectedDevices.map((device) => (
                  <li
                    key={device.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex flex-col gap-0.5">
                      <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                        {device.deviceName}
                      </span>
                      <span
                        className="font-mono-telemetry text-[11px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {device.remoteIp} · Paired {formatPairedTime(device.pairedAt)}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={revokingId === device.id}
                      onClick={() => void handleRevokeDevice(device.id)}
                      className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-60"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--status-err)',
                        color: 'var(--status-err)',
                      }}
                    >
                      {revokingId === device.id ? 'Revoking...' : 'Revoke'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      <div
        data-testid="remote-permissions-card"
        className="flex flex-col gap-4 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              Remote Preferences & Permissions
            </h3>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Control what paired phones can see and run on this machine. All sensitive permissions
              start OFF by default.
            </p>
          </div>
          {prefsSaved && (
            <span
              role="status"
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
              style={{
                backgroundColor: 'var(--diff-add-bg)',
                borderColor: 'var(--status-ok)',
                color: 'var(--status-ok)',
              }}
            >
              {prefsSaved}
            </span>
          )}
        </div>

        {prefsError && (
          <p
            role="alert"
            className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
            style={{
              backgroundColor: 'var(--diff-del-bg)',
              borderColor: 'var(--status-err)',
              color: 'var(--diff-del-text)',
            }}
          >
            {prefsError}
          </p>
        )}

        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="remote-phone-tab-name"
            className="text-xs font-medium"
            style={{ color: 'var(--text-primary)' }}
          >
            Tab name on your phone
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="remote-phone-tab-name"
              type="text"
              maxLength={64}
              value={prefs.phoneTabName}
              onChange={(e) => setPrefs((prev) => ({ ...prev, phoneTabName: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  void persistPreferences(prefs);
                }
              }}
              placeholder="Kiln Remote"
              className="min-w-[200px] flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="button"
              disabled={prefsBusy}
              onClick={() => void persistPreferences(prefs)}
              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-60"
              style={{
                backgroundColor: 'var(--accent)',
                borderColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              {prefsBusy ? 'Saving...' : 'Save Preferences'}
            </button>
          </div>
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 text-xs">
          <input
            type="checkbox"
            checked={prefs.shareNewChatsWithPhones}
            onChange={(e) =>
              void persistPreferences({
                ...prefs,
                shareNewChatsWithPhones: e.target.checked,
              })
            }
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span style={{ color: 'var(--text-primary)' }}>Share new chats with paired phones</span>
        </label>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            Permissions
          </span>
          <div className="flex flex-col gap-2">
            {PERMISSION_ITEMS.map((item) => {
              const checked = prefs.permissions[item.key];
              return (
                <label
                  key={item.key}
                  className="flex cursor-pointer items-start justify-between gap-3 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor:
                      item.highRisk && checked ? 'var(--status-err)' : 'var(--border-subtle)',
                  }}
                >
                  <div className="flex flex-col gap-0.5">
                    <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                      {item.label}
                    </span>
                    <span
                      className="text-[11px]"
                      style={{
                        color: item.highRisk ? 'var(--status-err)' : 'var(--text-secondary)',
                      }}
                    >
                      {item.description}
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    aria-label={item.label}
                    checked={checked}
                    onChange={() => handleTogglePermission(item.key)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
                  />
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            New phones start with
          </span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="New phones start with">
            {CAPABILITY_OPTIONS.map((cap) => {
              const active = prefs.defaultPhoneCapabilities.includes(cap.id);
              return (
                <button
                  key={cap.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleToggleCapability(cap.id)}
                  className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent)' : 'var(--bg-canvas)',
                    borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                    color: active ? 'var(--accent-fg)' : 'var(--text-primary)',
                  }}
                >
                  {cap.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
