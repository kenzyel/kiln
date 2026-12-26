import { createBrowserSpeechRecognition, type SpeechRecognitionLike } from './browserSpeech';
import { useEffect, useMemo, useRef, useState } from 'react';
import { invokeCommand, isTauriRuntime, listenEvent } from '../../lib/ipc';
import { useAppStore } from '../../store/useAppStore';
import type {
  ChatDeltaEvent,
  MessageRecord,
  ThreadRecord,
  VoiceInstallProgressEvent,
  VoiceProfile,
  VoiceStatus,
} from '../../types/kiln';

export const DEFAULT_VOICE_PROFILES: ReadonlyArray<VoiceProfile> = [
  { id: 'alba', name: 'Alba', accent: 'Scottish English', piperModel: 'en_GB-alba-medium' },
  { id: 'anna', name: 'Anna', accent: 'American English', piperModel: 'en_US-amy-medium' },
  { id: 'azelma', name: 'Azelma', accent: 'British English', piperModel: 'en_GB-aru-medium' },
  { id: 'charles', name: 'Charles', accent: 'American English', piperModel: 'en_US-ryan-medium' },
  { id: 'eponine', name: 'Eponine', accent: 'American English', piperModel: 'en_US-lessac-medium' },
  { id: 'eve', name: 'Eve', accent: 'Irish English', piperModel: 'en_GB-jenny_dioco-medium' },
  { id: 'fantine', name: 'Fantine', accent: 'American English', piperModel: 'en_US-kristin-medium' },
  {
    id: 'george',
    name: 'George',
    accent: 'Northern English',
    piperModel: 'en_GB-northern_english_male-medium',
  },
  { id: 'jane', name: 'Jane', accent: 'American English', piperModel: 'en_US-ljspeech-medium' },
  { id: 'javert', name: 'Javert', accent: 'American English', piperModel: 'en_US-joe-medium' },
  { id: 'marius', name: 'Marius', accent: 'American English', piperModel: 'en_US-bryce-medium' },
  { id: 'mary', name: 'Mary', accent: 'American English', piperModel: 'en_US-kathleen-low' },
  { id: 'michael', name: 'Michael', accent: 'American English', piperModel: 'en_US-john-medium' },
  { id: 'paul', name: 'Paul', accent: 'American English', piperModel: 'en_US-arctic-medium' },
  { id: 'vera', name: 'Vera', accent: 'British English', piperModel: 'en_GB-cori-medium' },
];

function createFallbackStatus(selectedVoice: string): VoiceStatus {
  return {
    installed: false,
    selectedVoice,
    availableVoices: [...DEFAULT_VOICE_PROFILES],
    downloadSizeMb: 696,
    spaceNeededMb: 2048,
    freeSpaceGb: 48.0,
    installDir: '%APPDATA%\\Kiln\\voice',
  };
}

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(result);
    };
    reader.onerror = () => reject(new Error('Failed to read recorded audio.'));
    reader.readAsDataURL(blob);
  });
}

function WaveformDivider() {
  const bars = [6,12,8,18,26,14,22,30,18,24,12,16,8,10,6];
  return (
    <div className="sound flex items-center justify-center gap-1" aria-hidden="true">
      {bars.map((height,i) => (
        <span key={i} className="w-1 rounded-full" style={{height:height*1.7, animationDelay:-i*.137+'s'}} />
      ))}
    </div>
  );
}

export function VoiceView() {
  const activeModel = useAppStore((s) => s.activeModel);
  const activePersonaId = useAppStore((s) => s.activePersonaId);
  const voiceStatus = useAppStore((s) => s.voiceStatus);
  const setVoiceStatus = useAppStore((s) => s.setVoiceStatus);
  const useBrowserSpeech = useAppStore((s) => s.voiceUseBrowserSpeech);
  const setUseBrowserSpeech = useAppStore((s) => s.setVoiceUseBrowserSpeech);
  const selectedVoice = useAppStore((s) => s.voiceSelectedProfile);
  const setSelectedVoice = useAppStore((s) => s.setVoiceSelectedProfile);
  const transcript = useAppStore((s) => s.voiceTranscript);
  const appendVoiceTurn = useAppStore((s) => s.appendVoiceTurn);

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installProgress, setInstallProgress] = useState<VoiceInstallProgressEvent | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const [phase, setPhase] = useState<'idle' | 'listening' | 'thinking' | 'speaking'>('idle');
  const [liveDraft, setLiveDraft] = useState('');
  const [manualInput, setManualInput] = useState('');
  const [streamingReply, setStreamingReply] = useState('');

  const voiceThreadIdRef = useRef<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const pendingTranscriptRef = useRef('');
  const streamingBufferRef = useRef('');
  const endRef = useRef<HTMLDivElement | null>(null);

  const status: VoiceStatus = useMemo(() => {
    if (voiceStatus) return voiceStatus;
    return createFallbackStatus(selectedVoice);
  }, [voiceStatus, selectedVoice]);

  const voices = status.availableVoices.length > 0 ? status.availableVoices : DEFAULT_VOICE_PROFILES;

  useEffect(() => {
    let disposed = false;
    let unlistenInstall: (() => void) | null = null;

    if (isTauriRuntime()) {
      void invokeCommand<VoiceStatus>('voice_get_status')
        .then((next) => {
          if (disposed) return;
          setVoiceStatus(next);
          setSelectedVoice(next.selectedVoice);
        })
        .catch((err) => {
          if (!disposed) {
            setVoiceError(err instanceof Error ? err.message : String(err));
          }
        });

      void listenEvent<VoiceInstallProgressEvent>('voice-install-progress', (payload) => {
        if (!disposed) {
          setInstallProgress(payload);
        }
      }).then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenInstall = fn;
        }
      });
    } else if (!voiceStatus) {
      setVoiceStatus(createFallbackStatus(selectedVoice));
    }

    return () => {
      disposed = true;
      if (unlistenInstall) unlistenInstall();
    };
  }, [selectedVoice, setSelectedVoice, setVoiceStatus, voiceStatus]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ behavior: 'auto' });
  }, [transcript.length, streamingReply]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
      if (activeAudioRef.current) {
        activeAudioRef.current.pause();
        activeAudioRef.current = null;
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const handleSelectVoice = async (voiceId: string) => {
    setSelectedVoice(voiceId);
    if (voiceStatus) {
      setVoiceStatus({ ...voiceStatus, selectedVoice: voiceId });
    }
    if (isTauriRuntime()) {
      try {
        await invokeCommand<VoiceProfile>('voice_set_profile', { voiceId });
      } catch (err) {
        setVoiceError(err instanceof Error ? err.message : String(err));
      }
    }
  };

  const handleInstallRuntime = async () => {
    setVoiceError(null);
    if (!isTauriRuntime()) {
      setVoiceError('Installing local Whisper and Piper runtimes requires the Kiln desktop app.');
      return;
    }
    setInstalling(true);
    setInstallProgress({ stage: 'starting', percent: 2, status: 'Preparing local voice runtime...' });
    try {
      const updated = await invokeCommand<VoiceStatus>('voice_install_runtime');
      setVoiceStatus(updated);
      setSelectedVoice(updated.selectedVoice);
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  };

  const speakText = async (text: string) => {
    const clean = text.trim();
    if (!clean) {
      setPhase('idle');
      return;
    }

    setPhase('speaking');
    if (status.installed && !useBrowserSpeech && isTauriRuntime()) {
      try {
        const base64Wav = await invokeCommand<string>('voice_synthesize_speech', {
          text: clean,
          voiceId: selectedVoice,
        });
        const audio = new Audio(`data:audio/wav;base64,${base64Wav}`);
        activeAudioRef.current = audio;
        audio.onended = () => {
          activeAudioRef.current = null;
          setPhase('idle');
        };
        audio.onerror = () => {
          activeAudioRef.current = null;
          setPhase('idle');
        };
        await audio.play();
        return;
      } catch (err) {
        setVoiceError(err instanceof Error ? err.message : String(err));
        setPhase('idle');
        return;
      }
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(clean);
      utterance.onend = () => setPhase('idle');
      utterance.onerror = () => setPhase('idle');
      window.speechSynthesis.speak(utterance);
    } else {
      setPhase('idle');
    }
  };

  const ensureVoiceThread = async (): Promise<string> => {
    if (voiceThreadIdRef.current) return voiceThreadIdRef.current;
    if (isTauriRuntime()) {
      const created = await invokeCommand<ThreadRecord>('db_create_thread', {
        input: {
          title: 'Voice Session',
          mode: 'voice',
          workspaceId: null,
          modelId: activeModel?.id ?? null,
          personaId: activePersonaId,
        },
      });
      voiceThreadIdRef.current = created.id;
      return created.id;
    }
    const localId = `voice-${Date.now()}`;
    voiceThreadIdRef.current = localId;
    return localId;
  };

  const sendSpokenPrompt = async (spokenText: string) => {
    const prompt = spokenText.trim();
    if (!prompt) {
      setPhase('idle');
      return;
    }

    setVoiceError(null);
    appendVoiceTurn({
      id: `user-${Date.now()}`,
      role: 'user',
      text: prompt,
      timestamp: Date.now(),
    });

    if (!activeModel) {
      const notice = 'Select or load a local chat model in the top rail to hear spoken replies.';
      setVoiceError(notice);
      setPhase('idle');
      return;
    }

    if (!isTauriRuntime()) {
      const previewReply = `Browser speech preview active for ${activeModel.name}. Connect the desktop runtime to run local inference.`;
      appendVoiceTurn({
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        text: previewReply,
        timestamp: Date.now(),
      });
      await speakText(previewReply);
      return;
    }

    setPhase('thinking');
    setStreamingReply('');
    streamingBufferRef.current = '';

    let unlistenDelta: (() => void) | null = null;
    try {
      const threadId = await ensureVoiceThread();
      unlistenDelta = await listenEvent<ChatDeltaEvent>('chat-delta', (payload) => {
        if (payload.threadId !== threadId) return;
        if (payload.contentDelta) {
          streamingBufferRef.current += payload.contentDelta;
          setStreamingReply(streamingBufferRef.current);
        }
        if (payload.error) {
          setVoiceError(payload.error);
        }
      });

      const assistantMessage = await invokeCommand<MessageRecord | null>('send_chat_message', {
        req: {
          threadId,
          content: prompt,
          modelId: activeModel.id,
          engine: activeModel.engine,
          baseUrl: activeModel.baseUrl ?? null,
          personaId: activePersonaId,
          images: [],
        },
      });

      const finalText = (assistantMessage?.content ?? streamingBufferRef.current).trim();
      setStreamingReply('');
      streamingBufferRef.current = '';

      if (finalText) {
        appendVoiceTurn({
          id: assistantMessage?.id ?? `assistant-${Date.now()}`,
          role: 'assistant',
          text: finalText,
          timestamp: Date.now(),
        });
        await speakText(finalText);
      } else {
        setPhase('idle');
      }
    } catch (err) {
      setStreamingReply('');
      setVoiceError(err instanceof Error ? err.message : String(err));
      setPhase('idle');
    } finally {
      if (unlistenDelta) unlistenDelta();
    }
  };

  const handleStartListening = async () => {
    setVoiceError(null);
    setLiveDraft('');
    pendingTranscriptRef.current = '';

    if (useBrowserSpeech || !status.installed) {
      const recognition = createBrowserSpeechRecognition();
      if (!recognition) {
        setVoiceError(
          'Browser SpeechRecognition is unavailable in this webview. Use the text input below to test voice replies.',
        );
        return;
      }
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = 'en-US';
      recognition.onresult = (event) => {
        let combined = '';
        for (let i = 0; i < event.results.length; i += 1) {
          combined += event.results[i][0].transcript;
        }
        pendingTranscriptRef.current = combined.trim();
        setLiveDraft(combined.trim());
      };
      recognition.onerror = (event) => {
        setVoiceError(`Microphone error: ${event.error}`);
        setPhase('idle');
      };
      recognition.onend = () => {
        recognitionRef.current = null;
      };
      recognitionRef.current = recognition;
      recognition.start();
      setPhase('listening');
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setVoiceError('Microphone capture is unavailable. Use the text input below to send a prompt.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };
      recorder.start();
      mediaRecorderRef.current = recorder;
      setPhase('listening');
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : String(err));
      setPhase('idle');
    }
  };

  const handleStopAndSend = async () => {
    if (recognitionRef.current) {
      recognitionRef.current.stop();
      recognitionRef.current = null;
      const captured = pendingTranscriptRef.current.trim();
      setLiveDraft('');
      pendingTranscriptRef.current = '';
      await sendSpokenPrompt(captured);
      return;
    }

    const recorder = mediaRecorderRef.current;
    if (recorder) {
      mediaRecorderRef.current = null;
      setPhase('thinking');
      const blob = await new Promise<Blob>((resolve) => {
        recorder.onstop = () => {
          recorder.stream.getTracks().forEach((track) => track.stop());
          resolve(new Blob(audioChunksRef.current, { type: 'audio/wav' }));
        };
        recorder.stop();
      });

      try {
        const audioBase64 = await blobToBase64(blob);
        const text = await invokeCommand<string>('voice_transcribe_wav', { audioBase64 });
        await sendSpokenPrompt(text);
      } catch (err) {
        setVoiceError(err instanceof Error ? err.message : String(err));
        setPhase('idle');
      }
      return;
    }

    setPhase('idle');
  };

  const handleInterrupt = async () => {
    if (recognitionRef.current) {
      recognitionRef.current.stop();
      recognitionRef.current = null;
    }
    if (mediaRecorderRef.current) {
      mediaRecorderRef.current.stream.getTracks().forEach((track) => track.stop());
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current = null;
    }
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (voiceThreadIdRef.current && isTauriRuntime()) {
      await invokeCommand<void>('stop_chat_stream', { threadId: voiceThreadIdRef.current }).catch(
        () => {},
      );
    }
    setStreamingReply('');
    setLiveDraft('');
    setPhase('idle');
  };

  const handleManualSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = manualInput.trim();
    if (!text || phase === 'thinking') return;
    setManualInput('');
    await sendSpokenPrompt(text);
  };

  const showSetup = !status.installed && !useBrowserSpeech;

  if (showSetup) {
    const spaceNeededGb = (status.spaceNeededMb / 1024).toFixed(1);
    return (
      <section
        id="panel-voice"
        role="tabpanel"
        aria-labelledby="tab-voice"
        data-testid="workspace-voice"
        className="voice-setup flex h-full w-full flex-col overflow-y-auto"
      >
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
          <div className="flex items-center gap-2.5">
            <span className="h-2 w-2 rounded-full bg-[var(--status-warn)]" />
            <div className="flex flex-col">
              <strong className="text-xs">{activeModel?.name ?? 'No model loaded'}</strong>
              <span className="text-[11px] text-[var(--text-muted)]">Local Whisper STT + Piper TTS ? Setup required</span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <label
              htmlFor="voice-profile-select"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Voice
            </label>
            <select
              id="voice-profile-select"
              aria-label="Voice profile"
              value={selectedVoice}
              onChange={(e) => void handleSelectVoice(e.target.value)}
              className="max-w-[170px] rounded-[var(--radius-sm)] border px-2 py-1 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-strong)',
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
        </header>
        <div className="voice-stage">
          <div className="vortex" aria-hidden="true"><WaveformDivider /></div>
          <h1 className="text-sm font-medium">Set up local voice</h1>
          <p className="max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
            Speak with the chat model you picked and hear it answer. Speech recognition and voice
            synthesis run locally on your computer.
          </p>
        </div>
        <div className="voice-install">
          {voiceError && (
            <p
              role="alert"
              className="rounded-[var(--radius-sm)] px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--diff-del-bg)',
                color: 'var(--diff-del-text)',
              }}
            >
              {voiceError}
            </p>
          )}

          {installing && installProgress && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span style={{ color: 'var(--text-secondary)' }}>{installProgress.status}</span>
                <span
                  className="font-mono-telemetry"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {Math.round(installProgress.percent)}%
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full"
                style={{ backgroundColor: 'var(--bg-surface-hover)' }}
                role="progressbar"
                aria-label="Voice runtime install progress"
                aria-valuenow={Math.round(installProgress.percent)}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div
                  className="h-full transition-all"
                  style={{
                    width: `${Math.min(100, Math.max(0, installProgress.percent))}%`,
                    backgroundColor: 'var(--accent)',
                  }}
                />
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <button
              type="button"
              disabled={installing}
              onClick={() => void handleInstallRuntime()}
              className="flex-1 rounded-[var(--radius-sm)] px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-60"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              {installing ? 'Installing...' : 'Install'}
            </button>
            <button
              type="button"
              disabled={installing}
              onClick={() => {
                setVoiceError(null);
                setUseBrowserSpeech(true);
              }}
              className="rounded-[var(--radius-sm)] border px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-60"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              Use Browser Speech Now
            </button>
          </div>

          <div
            className="grid grid-cols-3 gap-2 rounded-[var(--radius-sm)] border p-3 text-center"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex flex-col gap-0.5">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Download
              </span>
              <span
                className="font-mono-telemetry text-xs font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                ~{status.downloadSizeMb} MB
              </span>
            </div>
            <div className="flex flex-col gap-0.5">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Space needed
              </span>
              <span
                className="font-mono-telemetry text-xs font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                ~{spaceNeededGb} GB
              </span>
            </div>
            <div className="flex flex-col gap-0.5">
              <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Free space
              </span>
              <span
                className="font-mono-telemetry text-xs font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                {status.freeSpaceGb.toFixed(1)} GB
              </span>
            </div>
          </div>

          <div
            className="border-t pt-3"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <button
              type="button"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((prev) => !prev)}
              className="flex w-full items-center justify-between text-left text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span>What is downloaded</span>
              <span aria-hidden="true">{detailsOpen ? '-' : '+'}</span>
            </button>
            {detailsOpen && (
              <ul
                className="mt-2 flex flex-col gap-1 text-xs leading-relaxed"
                style={{ color: 'var(--text-muted)' }}
              >
                <li>Whisper.cpp local speech-to-text binary and ggml-base.en.bin model.</li>
                <li>Piper local neural text-to-speech binary and selected ONNX voice model.</li>
                <li>
                  Stored locally in <code className="font-mono-telemetry">{status.installDir}</code>.
                </li>
              </ul>
            )}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      id="panel-voice"
      role="tabpanel"
      aria-labelledby="tab-voice"
      data-testid="workspace-voice"
      className="flex h-full w-full flex-col overflow-hidden"
    >
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2.5">
          <span
            className="h-2 w-2 rounded-full"
            style={{
              backgroundColor:
                phase === 'listening'
                  ? 'var(--accent)'
                  : phase === 'thinking' || phase === 'speaking'
                    ? 'var(--status-warn)'
                    : 'var(--status-ok)',
            }}
            aria-hidden="true"
          />
          <div className="flex flex-col">
            <span className="text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
              {activeModel ? activeModel.name : 'No model loaded'}
            </span>
            <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {status.installed && !useBrowserSpeech
                ? 'Local Whisper STT + Piper TTS'
                : 'Browser Speech mode'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <label
            htmlFor="active-voice-select"
            className="text-xs font-medium"
            style={{ color: 'var(--text-secondary)' }}
          >
            Voice
          </label>
          <select
            id="active-voice-select"
            aria-label="Active voice profile"
            value={selectedVoice}
            onChange={(e) => void handleSelectVoice(e.target.value)}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            {voices.map((voice) => (
              <option key={voice.id} value={voice.id}>
                {voice.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div
        data-testid="voice-active-stage"
        className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col gap-3 overflow-y-auto px-5 py-6"
      >
        {voiceError && (
          <p
            role="alert"
            className="rounded-[var(--radius-sm)] px-3 py-2 text-xs"
            style={{
              backgroundColor: 'var(--diff-del-bg)',
              color: 'var(--diff-del-text)',
            }}
          >
            {voiceError}
          </p>
        )}

        {transcript.length === 0 && !liveDraft && !streamingReply ? (
          <div
            className="my-auto flex flex-col items-center gap-3 rounded-[var(--radius-md)] border p-6 text-center"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className={phase === 'listening' ? 'vortex listening' : 'vortex'}><WaveformDivider /></div>
            <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>
              Ready to talk
            </p>
            <p className="max-w-md text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Press Start Listening to speak with your local model, or type a message below to test
              spoken replies without a microphone.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {transcript.map((turn) => {
              const isUser = turn.role === 'user';
              return (
                <div
                  key={turn.id}
                  className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className="max-w-[85%] rounded-[var(--radius-md)] border px-3.5 py-2.5 text-sm leading-relaxed"
                    style={{
                      backgroundColor: isUser ? 'var(--accent-soft)' : 'var(--bg-surface)',
                      borderColor: isUser ? 'var(--accent)' : 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <span
                      className="mb-1 block text-[10px] font-semibold uppercase"
                      style={{ color: isUser ? 'var(--accent-link)' : 'var(--text-muted)' }}
                    >
                      {isUser ? 'You' : activeModel?.name ?? 'Assistant'}
                    </span>
                    <p>{turn.text}</p>
                  </div>
                </div>
              );
            })}

            {liveDraft && (
              <div className="flex justify-end">
                <div
                  className="max-w-[85%] rounded-[var(--radius-md)] border border-dashed px-3.5 py-2.5 text-sm"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--accent)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  {liveDraft}
                </div>
              </div>
            )}

            {streamingReply && (
              <div className="flex justify-start">
                <div
                  className="max-w-[85%] rounded-[var(--radius-md)] border px-3.5 py-2.5 text-sm leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {streamingReply}
                </div>
              </div>
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div
        className="shrink-0 border-t px-5 py-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-3">
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {phase === 'idle' && (
              <button
                type="button"
                onClick={() => void handleStartListening()}
                className="rounded-[var(--radius-sm)] px-5 py-2 text-sm font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Start Listening
              </button>
            )}

            {phase === 'listening' && (
              <button
                type="button"
                onClick={() => void handleStopAndSend()}
                className="rounded-[var(--radius-sm)] px-5 py-2 text-sm font-semibold transition-colors"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                Stop & Send
              </button>
            )}

            {(phase === 'listening' || phase === 'thinking' || phase === 'speaking') && (
              <button
                type="button"
                onClick={() => void handleInterrupt()}
                className="rounded-[var(--radius-sm)] border px-4 py-2 text-sm font-medium transition-colors hover:bg-[var(--bg-surface-hover)]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                Interrupt
              </button>
            )}
          </div>

          <form onSubmit={(e) => void handleManualSubmit(e)} className="flex items-center gap-2">
            <input
              type="text"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              aria-label="Type a voice message"
              placeholder="Or type a message to test spoken replies..."
              className="min-w-0 flex-1 rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="submit"
              disabled={!manualInput.trim() || phase === 'thinking'}
              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-surface-hover)] disabled:opacity-50"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              Send
            </button>
          </form>
        </div>
      </div>
    </section>
  );
}
