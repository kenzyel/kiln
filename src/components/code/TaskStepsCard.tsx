import type { AgentStep, AgentStepStatus } from '../../types/kiln';

export interface TaskStepsCardProps {
  steps: AgentStep[];
}

function statusMeta(status: AgentStepStatus): { label: string; color: string; dot: string } {
  switch (status) {
    case 'done':
      return { label: 'Done', color: 'var(--status-ok)', dot: 'var(--status-ok)' };
    case 'in_progress':
      return { label: 'In Progress', color: 'var(--accent)', dot: 'var(--accent)' };
    case 'error':
      return { label: 'Failed', color: 'var(--status-err)', dot: 'var(--status-err)' };
    default:
      return { label: 'Pending', color: 'var(--text-muted)', dot: 'var(--border-strong)' };
  }
}

export function TaskStepsCard({ steps }: TaskStepsCardProps) {
  if (steps.length === 0) {
    return null;
  }

  const completed = steps.filter((s) => s.status === 'done').length;

  return (
    <section
      data-testid="task-steps-card"
      aria-label="Agent task steps"
      className="rounded-[var(--radius-md)] border p-3"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="mb-2 flex items-center justify-between">
        <h3
          className="text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: 'var(--text-secondary)' }}
        >
          Task Steps
        </h3>
        <span
          className="font-mono-telemetry text-[11px]"
          style={{ color: 'var(--text-muted)' }}
        >
          {completed}/{steps.length}
        </span>
      </div>

      <ol className="flex flex-col gap-1.5">
        {steps.map((step) => {
          const meta = statusMeta(step.status);
          return (
            <li
              key={step.id}
              className="flex items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-xs"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor:
                  step.status === 'in_progress' ? 'var(--accent)' : 'var(--border-subtle)',
              }}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: meta.dot }}
                />
                <span className="truncate" style={{ color: 'var(--text-primary)' }}>
                  {step.title}
                </span>
              </span>
              <span
                className="shrink-0 text-[11px] font-medium"
                style={{ color: meta.color }}
              >
                {meta.label}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
