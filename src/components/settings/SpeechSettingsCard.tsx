import { useEffect, useRef, useState } from 'react';
import { invokeCommand, isTauriRuntime } from '../../lib/ipc';
import type {
  DictationEngine,
  TalkMode,
  TtsEngine,
  VoiceProfile,
  VoiceSpeechPreferences,
  VoiceStatus,
} from '../../types/kiln';

const DEFAULT_SPEECH_PREFS: VoiceSpeechPreferences = {
  dictationEngine: 'faster-whisper',
  ttsEngine: 'voice',
  talkMode: 'hands-free',
  micThreshold: 0,
  dontListenWhileSpeaking: true,
  enableReadAloud: false,
  selectedMicId: 'default',
  piperVoice: 'alba',
};

const DICTATION_ENGINES: { id: DictationEngine; label: string }[] = [
  { id: 'faster-whisper', label: 'faster-whisper' },
  { id: 'parakeet', label: 'Parakeet' },
  { id: 'external-http', label: 'External HTTP' },
  { id: 'kiln-engine', label: 'Kiln Engine' },
];

const TTS_ENGINES: { id: TtsEngine; label: string }[] = [
  { id: 'voice', label: 'Voice' },
  { id: 'piper-neural', label: 'Piper neural' },
  { id: 'external-http', label: 'External HTTP' },
  { id: 'kiln-engine', label: 'Kiln Engine' },
];

const TALK_MODES: { id: TalkMode; label: string }[] = [
  { id: 'hands-free', label: 'Hands-free' },
  { id: 'push-to-talk', label: 'Push-to-talk' },
];

const FALLBACK_VOICES: VoiceProfile[] = [
  { id: 'alba', name: 'Alba', accent: 'Scottish English', piperModel: 'en_GB-alba-medium' },
  { id: 'anna', name: 'Anna', accent: 'American English', piperModel: 'en_US-amy-medium' },
  { id: 'azelma', name: 'Azelma', accent: 'British English', piperModel: 'en_GB-aru-medium' },
  { id: 'charles', name: 'Charles', accent: 'American English', piperModel: 'en_US-ryan-medium' },
  { id: 'eponine', name: 'Eponine', accent: 'American English', piperModel: 'en_US-lessac-medium' },
  { id: 'eve', name: 'Eve', accent: 'Irish English', piperModel: 'en_GB-jenny_dioco-medium' },
  { id: 'fantine', name: 'Fantine', accent: 'American English', piperModel: 'en_US-kristin-medium' },
  { id: 'george', name: 'George', accent: 'Northern English', piperModel: 'en_GB-northern_english_male-medium' },
  { id: 'jane', name: 'Jane', accent: 'American English', piperModel: 'en_US-ljspeech-medium' },
  { id: 'javert', name: 'Javert', accent: 'American English', piperModel: 'en_US-joe-medium' },
  { id: 'marius', name: 'Marius', accent: 'American English', piperModel: 'en_US-bryce-medium' },
  { id: 'mary', name: 'Mary', accent: 'American English', piperModel: 'en_US-kathleen-low' },
  { id: 'michael', name: 'Michael', accent: 'American English', piperModel: 'en_US-john-medium' },
  { id: 'paul', name: 'Paul', accent: 'American English', piperModel: 'en_US-arctic-medium' },
  { id: 'vera', name: 'Vera', accent: 'British English', piperModel: 'en_GB-cori-medium' },
];

interface MicDeviceOption {
  deviceId: string;
  label: string;
}

function isValidSpeechPreferences(value: unknown): value is VoiceSpeechPreferences {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Partial<VoiceSpeechPreferences>;
  return (
    typeof obj.dictationEngine === 'string' &&
    typeof obj.ttsEngine === 'string' &&
    typeof obj.talkMode === 'string' &&
    typeof obj.micThreshold === 'number'
  );
}

export function SpeechSettingsCard() {
  const [prefs, setPrefs] = useState<VoiceSpeechPreferences>(DEFAULT_SPEECH_PREFS);
  const [voices, setVoices] = useState<VoiceProfile[]>(FALLBACK_VOICES);
  const [micDevices, setMicDevices] = useState<MicDeviceOption[]>([
    { deviceId: 'default', label: 'System default' },
  ]);
  const [testingMic, setTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micMessage, setMicMessage] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const savedTimerRef = useRef<number | null>(null);

  const stopMicTest = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setTestingMic(false);
    setMicLevel(0);
  };

  useEffect(() => {
    let cancelled = false;

    const loadInitial = async () => {
      if (isTauriRuntime()) {
        try {
          const [loadedPrefs, status] = await Promise.all([
            invokeCommand<VoiceSpeechPreferences>('voice_get_preferences').catch(() => null),
            invokeCommand<VoiceStatus>('voice_get_status').catch(() => null),
          ]);
          if (cancelled) return;
          if (isValidSpeechPreferences(loadedPrefs)) {
            setPrefs({ ...DEFAULT_SPEECH_PREFS, ...loadedPrefs });
          }
          if (status && Array.isArray(status.availableVoices) && status.availableVoices.length > 0) {
            setVoices(status.availableVoices);
          }
        } catch {
          // Keep defaults if backend is unavailable in preview/tests.
        }
      }

      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          if (cancelled) return;
          const inputs = devices
            .filter((d) => d.kind === 'audioinput')
            .map((d, idx) => ({
              deviceId: d.deviceId || `mic-${idx + 1}`,
              label: d.label || `Microphone ${idx + 1}`,
            }));
          const hasDefault = inputs.some((d) => d.deviceId === 'default');
          setMicDevices(
            hasDefault ? inputs : [{ deviceId: 'default', label: 'System default' }, ...inputs],
          );
        } catch {
          // Keep System default fallback when permission is not granted.
        }
      }
    };

    void loadInitial();

    return () => {
      cancelled = true;
      stopMicTest();
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const persistPrefs = async (next: VoiceSpeechPreferences) => {
    setPrefs(next);
    setSaveError(null);
    try {
      if (isTauriRuntime()) {
        const saved = await invokeCommand<VoiceSpeechPreferences>('voice_save_preferences', {
          prefs: next,
        });
        if (isValidSpeechPreferences(saved)) {
          setPrefs({ ...DEFAULT_SPEECH_PREFS, ...saved });
        }
      }
      setSavedNotice('Saved');
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = window.setTimeout(() => setSavedNotice(null), 1800);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleMicTest = async () => {
    setMicMessage(null);
    if (testingMic) {
      stopMicTest();
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMicMessage('Microphone capture is not available in this browser or runtime.');
      return;
    }

    try {
      const audioConstraint: MediaTrackConstraints | boolean =
        prefs.selectedMicId && prefs.selectedMicId !== 'default'
          ? { deviceId: { ideal: prefs.selectedMicId } }
          : true;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraint });
      streamRef.current = stream;

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        setTestingMic(true);
        setMicMessage('Microphone permission granted. Live level meter is unavailable here.');
        return;
      }

      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      setTestingMic(true);

      const sample = () => {
        if (!streamRef.current) return;
        analyser.getByteTimeDomainData(data);
        let sumSquares = 0;
        for (let i = 0; i < data.length; i += 1) {
          const normalized = (data[i] - 128) / 128;
          sumSquares += normalized * normalized;
        }
        const rms = Math.sqrt(sumSquares / data.length);
        setMicLevel(Math.min(100, Math.round(rms * 260)));
        rafRef.current = window.requestAnimationFrame(sample);
      };
      sample();
    } catch (err) {
      stopMicTest();
      const detail = err instanceof Error ? err.message : String(err);
      setMicMessage(`Could not access microphone: ${detail}`);
    }
  };

  return (
    <div
      data-testid="speech-settings-card"
      className="flex flex-col gap-4 rounded-[var(--radius-md)] border p-4"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            Speech Settings
          </h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Configure local dictation, microphone sensitivity, talk mode, and read-aloud TTS.
          </p>
        </div>
        {savedNotice && (
          <span
            role="status"
            className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--diff-add-bg)',
              borderColor: 'var(--status-ok)',
              color: 'var(--status-ok)',
            }}
          >
            {savedNotice}
          </span>
        )}
      </div>

      {saveError && (
        <p
          role="alert"
          className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            borderColor: 'var(--status-err)',
            color: 'var(--diff-del-text)',
          }}
        >
          {saveError}
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
          Dictation engine
        </span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Dictation engine">
          {DICTATION_ENGINES.map((engine) => {
            const active = prefs.dictationEngine === engine.id;
            return (
              <button
                key={engine.id}
                type="button"
                aria-pressed={active}
                onClick={() => void persistPrefs({ ...prefs, dictationEngine: engine.id })}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent)' : 'var(--bg-canvas)',
                  borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                  color: active ? 'var(--accent-fg)' : 'var(--text-primary)',
                }}
              >
                {engine.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="speech-mic-select"
          className="text-xs font-medium"
          style={{ color: 'var(--text-primary)' }}
        >
          Microphone
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <select
            id="speech-mic-select"
            value={prefs.selectedMicId}
            onChange={(e) => void persistPrefs({ ...prefs, selectedMicId: e.target.value })}
            className="min-w-[200px] flex-1 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {micDevices.map((dev) => (
              <option key={dev.deviceId} value={dev.deviceId}>
                {dev.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void handleToggleMicTest()}
            className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors"
            style={{
              backgroundColor: testingMic ? 'var(--accent)' : 'var(--bg-canvas)',
              borderColor: testingMic ? 'var(--accent)' : 'var(--border-subtle)',
              color: testingMic ? 'var(--accent-fg)' : 'var(--text-primary)',
            }}
          >
            {testingMic ? 'Stop test' : 'Test microphone'}
          </button>
        </div>

        {testingMic && (
          <div className="mt-1 flex items-center gap-2" aria-label="Microphone input level">
            <div
              className="h-2 flex-1 overflow-hidden rounded-full border"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div
                className="h-full transition-all duration-75"
                style={{
                  width: `${micLevel}%`,
                  backgroundColor: 'var(--status-ok)',
                }}
              />
            </div>
            <span
              className="font-mono-telemetry w-9 text-right text-[11px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {micLevel}%
            </span>
          </div>
        )}

        {micMessage && (
          <p role="status" className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            {micMessage}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
          Voice: how you talk
        </span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Voice talk mode">
          {TALK_MODES.map((mode) => {
            const active = prefs.talkMode === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                aria-pressed={active}
                onClick={() => void persistPrefs({ ...prefs, talkMode: mode.id })}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent)' : 'var(--bg-canvas)',
                  borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                  color: active ? 'var(--accent-fg)' : 'var(--text-primary)',
                }}
              >
                {mode.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="speech-mic-threshold"
            className="text-xs font-medium"
            style={{ color: 'var(--text-primary)' }}
          >
            Microphone threshold
          </label>
          <span
            data-testid="mic-threshold-value"
            className="font-mono-telemetry text-xs"
            style={{ color: 'var(--text-secondary)' }}
          >
            {prefs.micThreshold === 0 ? '0 (Off)' : `${prefs.micThreshold}%`}
          </span>
        </div>
        <input
          id="speech-mic-threshold"
          type="range"
          min={0}
          max={100}
          step={1}
          value={prefs.micThreshold}
          onChange={(e) => {
            const nextVal = Number(e.target.value);
            void persistPrefs({ ...prefs, micThreshold: Number.isFinite(nextVal) ? nextVal : 0 });
          }}
          className="w-full accent-[var(--accent)]"
        />
      </div>

      <div className="flex flex-col gap-2">
        <label className="flex cursor-pointer items-center gap-2.5 text-xs">
          <input
            type="checkbox"
            checked={prefs.dontListenWhileSpeaking}
            onChange={(e) =>
              void persistPrefs({ ...prefs, dontListenWhileSpeaking: e.target.checked })
            }
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span style={{ color: 'var(--text-primary)' }}>Don't listen while it speaks</span>
        </label>

        <label className="flex cursor-pointer items-center gap-2.5 text-xs">
          <input
            type="checkbox"
            checked={prefs.enableReadAloud}
            onChange={(e) => void persistPrefs({ ...prefs, enableReadAloud: e.target.checked })}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span style={{ color: 'var(--text-primary)' }}>Enable read-aloud</span>
        </label>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium" style={{ color: 'var(--text-primary)' }}>
          TTS Engine
        </span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="TTS Engine">
          {TTS_ENGINES.map((engine) => {
            const active = prefs.ttsEngine === engine.id;
            return (
              <button
                key={engine.id}
                type="button"
                aria-pressed={active}
                onClick={() => void persistPrefs({ ...prefs, ttsEngine: engine.id })}
                className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs font-medium transition-colors"
                style={{
                  backgroundColor: active ? 'var(--accent)' : 'var(--bg-canvas)',
                  borderColor: active ? 'var(--accent)' : 'var(--border-subtle)',
                  color: active ? 'var(--accent-fg)' : 'var(--text-primary)',
                }}
              >
                {engine.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="speech-voice-select"
          className="text-xs font-medium"
          style={{ color: 'var(--text-primary)' }}
        >
          TTS Voice
        </label>
        <select
          id="speech-voice-select"
          value={prefs.piperVoice}
          onChange={(e) => void persistPrefs({ ...prefs, piperVoice: e.target.value })}
          className="max-w-sm rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          {voices.map((voice) => (
            <option key={voice.id} value={voice.id}>
              {voice.name} ({voice.accent})
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
