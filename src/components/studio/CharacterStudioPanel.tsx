import { useState } from 'react';
import type {
  CharacterTrainProgressEvent,
  CharacterTrainRequest,
  StudioCharacterRecord,
} from '../../types/kiln';

interface CharacterStudioPanelProps {
  characters: StudioCharacterRecord[];
  trainProgress: CharacterTrainProgressEvent | null;
  training: boolean;
  error: string | null;
  onStartTraining: (req: CharacterTrainRequest) => Promise<void>;
  onCancelTraining: () => Promise<void>;
  onDeleteCharacter: (id: string) => Promise<void>;
  onUseCharacter: (character: StudioCharacterRecord, targetLane: 'image' | 'video') => void;
}

const BASE_MODEL_PRESETS = [
  { value: 'sdxl', label: 'SDXL 1.0 (1024px)' },
  { value: 'sd15', label: 'SD 1.5 (512px, low VRAM)' },
];

export function CharacterStudioPanel({
  characters,
  trainProgress,
  training,
  error,
  onStartTraining,
  onCancelTraining,
  onDeleteCharacter,
  onUseCharacter,
}: CharacterStudioPanelProps) {
  const [name, setName] = useState('');
  const [triggerWord, setTriggerWord] = useState('');
  const [baseModel, setBaseModel] = useState('sdxl');
  const [datasetDir, setDatasetDir] = useState('');
  const [steps, setSteps] = useState(800);
  const [learningRate, setLearningRate] = useState(0.0001);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!name.trim() || !triggerWord.trim() || !datasetDir.trim()) {
      setFormError('Character name, trigger word, and dataset folder are required.');
      return;
    }
    await onStartTraining({
      name: name.trim(),
      triggerWord: triggerWord.trim(),
      baseModel,
      datasetDir: datasetDir.trim(),
      steps: Math.max(100, steps),
      learningRate,
      networkDim: 16,
    });
  };

  const progressPct =
    trainProgress && trainProgress.totalSteps > 0
      ? Math.min(100, Math.round((trainProgress.step / trainProgress.totalSteps) * 100))
      : 0;

  return (
    <div
      data-testid="character-studio-panel"
      className="flex flex-1 flex-col gap-5 overflow-y-auto p-5"
    >
      <div>
        <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
          Character Studio (Local LoRA Trainer)
        </h2>
        <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
          Train a reusable character LoRA from 5 to 30 local reference photos in an isolated Python
          environment, then apply it across Image and Video lanes.
        </p>
      </div>

      {(error || formError) && (
        <p
          role="alert"
          className="rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
          style={{
            backgroundColor: 'var(--diff-del-bg)',
            borderColor: 'var(--status-err)',
            color: 'var(--diff-del-text)',
          }}
        >
          {formError ?? error}
        </p>
      )}

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border p-4"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Train New Character LoRA
        </h3>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="char-name"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Character Name
            </label>
            <input
              id="char-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Aria"
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="char-trigger"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Trigger Word
            </label>
            <input
              id="char-trigger"
              type="text"
              value={triggerWord}
              onChange={(e) => setTriggerWord(e.target.value)}
              placeholder="e.g. sks_aria"
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="char-base-model"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Base Model
            </label>
            <select
              id="char-base-model"
              value={baseModel}
              onChange={(e) => setBaseModel(e.target.value)}
              className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {BASE_MODEL_PRESETS.map((preset) => (
                <option key={preset.value} value={preset.value}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="char-dataset"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Dataset Folder (5 to 30 images)
            </label>
            <input
              id="char-dataset"
              type="text"
              value={datasetDir}
              onChange={(e) => setDatasetDir(e.target.value)}
              placeholder="C:\Datasets\aria_photos"
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="char-steps"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Training Steps
            </label>
            <input
              id="char-steps"
              type="number"
              min={100}
              max={4000}
              step={50}
              value={steps}
              onChange={(e) => setSteps(Number(e.target.value))}
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label
              htmlFor="char-lr"
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Learning Rate
            </label>
            <input
              id="char-lr"
              type="number"
              step={0.00001}
              min={0.00001}
              max={0.01}
              value={learningRate}
              onChange={(e) => setLearningRate(Number(e.target.value))}
              className="font-mono-telemetry rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>

        {(training || trainProgress) && (
          <div
            className="flex flex-col gap-1.5 rounded-[var(--radius-sm)] border p-3"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                {trainProgress?.status ?? 'Training'}
              </span>
              <span className="font-mono-telemetry text-[11px]" style={{ color: 'var(--text-muted)' }}>
                {trainProgress
                  ? `Step ${trainProgress.step}/${trainProgress.totalSteps} (${progressPct}%)`
                  : 'Initializing...'}
              </span>
            </div>
            <div
              className="h-1.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--bg-surface)' }}
            >
              <div
                className="h-full transition-all"
                style={{
                  width: `${Math.max(4, progressPct)}%`,
                  backgroundColor: 'var(--accent)',
                }}
              />
            </div>
            {trainProgress?.message && (
              <p className="font-mono-telemetry truncate text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                {trainProgress.message}
              </p>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          {training ? (
            <button
              type="button"
              onClick={() => void onCancelTraining()}
              className="rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--status-err)',
                color: 'var(--status-err)',
              }}
            >
              Cancel Training
            </button>
          ) : (
            <button
              type="submit"
              className="rounded-[var(--radius-sm)] px-3.5 py-1.5 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              Start LoRA Training
            </button>
          )}
        </div>
      </form>

      <div className="flex flex-col gap-2.5">
        <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
          Trained Characters ({characters.length})
        </h3>

        {characters.length === 0 ? (
          <div
            className="rounded-[var(--radius-md)] border p-6 text-center text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)',
            }}
          >
            No trained characters yet. Train a character LoRA above to use it across Image and Video
            generations.
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {characters.map((ch) => (
              <li
                key={ch.id}
                className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-4"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {ch.name}
                    </h4>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5"
                        style={{
                          backgroundColor: 'var(--accent-soft)',
                          borderColor: 'var(--accent)',
                          color: 'var(--accent-link)',
                        }}
                      >
                        {ch.triggerWord}
                      </span>
                      <span
                        className="font-mono-telemetry rounded-[var(--radius-sm)] border px-1.5 py-0.5 uppercase"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {ch.baseModel}
                      </span>
                    </div>
                  </div>
                  <span
                    className="font-mono-telemetry text-[11px]"
                    style={{
                      color:
                        ch.status === 'ready'
                          ? 'var(--status-ok)'
                          : ch.status === 'failed'
                            ? 'var(--status-err)'
                            : 'var(--status-warn)',
                    }}
                  >
                    {ch.status}
                  </span>
                </div>

                <p
                  className="font-mono-telemetry truncate text-[11px]"
                  style={{ color: 'var(--text-muted)' }}
                  title={ch.loraPath}
                >
                  {ch.loraPath}
                </p>

                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    disabled={ch.status !== 'ready'}
                    onClick={() => onUseCharacter(ch, 'image')}
                    className="rounded-[var(--radius-sm)] px-2.5 py-1 text-xs font-semibold transition-colors"
                    style={{
                      backgroundColor: 'var(--accent)',
                      color: 'var(--accent-fg)',
                    }}
                  >
                    Use in Image
                  </button>
                  <button
                    type="button"
                    disabled={ch.status !== 'ready'}
                    onClick={() => onUseCharacter(ch, 'video')}
                    className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Use in Video
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteCharacter(ch.id)}
                    className="ml-auto rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--status-err)',
                      color: 'var(--status-err)',
                    }}
                  >
                    Delete
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
