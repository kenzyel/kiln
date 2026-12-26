import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { TerminalPane } from '../TerminalPane';
import { useAppStore } from '../../../store/useAppStore';
import { invokeCommand, isTauriRuntime } from '../../../lib/ipc';

vi.mock('../../../lib/ipc', () => ({
  isTauriRuntime: vi.fn(() => false),
  invokeCommand: vi.fn(),
  listenEvent: vi.fn(() => Promise.resolve(() => {})),
}));

describe('TerminalPane', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.mocked(isTauriRuntime).mockReturnValue(false);
    useAppStore.setState({
      theme: 'light',
      activeWorkspace: 'C:/repo',
    });
  });

  it('toggles between Problems, Output, Terminal, and Agent Output tabs and displays streamed agent lines', async () => {
    const user = userEvent.setup();
    render(
      <TerminalPane
        workspacePath="C:/repo"
        agentLines={['$ cargo test', 'test result: ok. 4 passed']}
      />,
    );

    const problemsTab = screen.getByRole('tab', { name: /^problems/i });
    const outputTab = screen.getByRole('tab', { name: /^output$/i });
    const shellTab = screen.getByRole('tab', { name: /^terminal$/i });
    const agentTab = screen.getByRole('tab', { name: /agent output/i });

    expect(shellTab).toHaveAttribute('aria-selected', 'true');
    expect(agentTab).toHaveAttribute('aria-selected', 'false');

    await user.click(problemsTab);
    expect(problemsTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/no problems have been detected/i)).toBeInTheDocument();

    await user.click(outputTab);
    expect(outputTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/\[workspace\] C:\/repo/i)).toBeInTheDocument();

    await user.click(agentTab);

    expect(agentTab).toHaveAttribute('aria-selected', 'true');
    expect(shellTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByText('$ cargo test')).toBeInTheDocument();
    expect(screen.getByText('test result: ok. 4 passed')).toBeInTheDocument();

    await user.click(shellTab);
    expect(shellTab).toHaveAttribute('aria-selected', 'true');
  });

  it('collapses and expands by hiding without unmounting or killing the PTY session', async () => {
    const user = userEvent.setup();
    vi.mocked(isTauriRuntime).mockReturnValue(true);
    vi.mocked(invokeCommand).mockResolvedValue('session-123');

    const { unmount } = render(<TerminalPane workspacePath="C:/repo" agentLines={['line 1']} />);

    await waitFor(() => {
      expect(invokeCommand).toHaveBeenCalledWith('pty_spawn', {
        cwd: 'C:/repo',
        cols: 80,
        rows: 14,
      });
    });

    const body = screen.getByTestId('terminal-pane-body');
    const toggleBtn = screen.getByRole('button', { name: /collapse terminal/i });
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(body).toBeVisible();
    expect(body).not.toHaveAttribute('hidden');

    await user.click(toggleBtn);
    const expandBtn = screen.getByRole('button', { name: /expand terminal/i });
    expect(expandBtn).toHaveAttribute('aria-expanded', 'false');
    expect(body).toBeInTheDocument();
    expect(body).toHaveAttribute('hidden');
    expect(body).not.toBeVisible();
    expect(invokeCommand).not.toHaveBeenCalledWith('pty_kill', expect.anything());

    await user.click(expandBtn);
    expect(screen.getByRole('button', { name: /collapse terminal/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(body).toBeVisible();
    expect(body).not.toHaveAttribute('hidden');
    expect(
      vi.mocked(invokeCommand).mock.calls.filter(([cmd]) => cmd === 'pty_spawn'),
    ).toHaveLength(1);

    unmount();
    expect(invokeCommand).toHaveBeenCalledWith('pty_kill', { sessionId: 'session-123' });
  });

  it('renders Clear and Restart Shell controls', async () => {
    const user = userEvent.setup();
    const onClearAgentOutput = vi.fn();
    render(
      <TerminalPane
        workspacePath="C:/repo"
        agentLines={['build ok']}
        onClearAgentOutput={onClearAgentOutput}
      />,
    );

    expect(screen.getByRole('button', { name: /clear/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /restart shell/i })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: /agent output/i }));
    await user.click(screen.getByRole('button', { name: /clear/i }));
    expect(onClearAgentOutput).toHaveBeenCalledTimes(1);
  });
});
