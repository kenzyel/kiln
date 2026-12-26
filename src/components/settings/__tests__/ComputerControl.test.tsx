import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { SettingsView } from '../SettingsView';
import { useAppStore } from '../../../store/useAppStore';
import * as ipc from '../../../lib/ipc';

describe('Computer Control (Beta) Settings Panel', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAppStore.setState({
      activeTab: 'settings',
      settingsCategory: 'agent',
      settingsSection: 'agent',
      agentSubSection: 'overview',
    });
  });

  it('renders OFF by default, toggles enabled, manages approved apps, and tests screenshot', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);

    let enabledState = false;
    let allowedAppsState: string[] = [];

    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'computer_get_status') {
        return {
          enabled: enabledState,
          allowedApps: allowedAppsState,
          activeWindowTitle: 'Kiln',
          blockedWindowsNote:
            'Password managers, terminals, shells, and OS security or UAC dialogs are permanently blocked.',
        };
      }
      if (cmd === 'computer_set_enabled') {
        enabledState = Boolean(args?.enabled);
        return {
          enabled: enabledState,
          allowedApps: allowedAppsState,
          activeWindowTitle: 'Kiln',
          blockedWindowsNote:
            'Password managers, terminals, shells, and OS security or UAC dialogs are permanently blocked.',
        };
      }
      if (cmd === 'computer_set_allowed_apps') {
        allowedAppsState = ((args?.apps as string[]) ?? []).map((s) => s.toLowerCase());
        return {
          enabled: enabledState,
          allowedApps: allowedAppsState,
          activeWindowTitle: 'Kiln',
          blockedWindowsNote:
            'Password managers, terminals, shells, and OS security or UAC dialogs are permanently blocked.',
        };
      }
      if (cmd === 'computer_capture_screenshot') {
        return {
          width: 1280,
          height: 720,
          activeWindowTitle: 'Notepad - notes.txt',
          blocked: false,
          base64Png: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        };
      }
      return null;
    });

    const user = userEvent.setup();
    render(<SettingsView />);

    await user.click(screen.getByRole('button', { name: /Computer Control \(Beta\)/i }));

    const toggle = await screen.findByRole('switch', {
      name: /Enable Computer Control \(Beta\)/i,
    });
    expect(toggle).toHaveAttribute('aria-checked', 'false');

    const screenshotBtn = screen.getByRole('button', { name: /Test Screenshot/i });
    expect(screenshotBtn).toBeDisabled();

    // Enable Computer Control
    await user.click(toggle);
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('computer_set_enabled', { enabled: true });
    });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screenshotBtn).toBeEnabled();

    // Add approved app
    const appInput = screen.getByLabelText(/App or window title substring/i);
    await user.type(appInput, 'Notepad');
    await user.click(screen.getByRole('button', { name: /Add App/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('computer_set_allowed_apps', {
        apps: ['notepad'],
      });
    });
    expect(await screen.findByText('notepad')).toBeInTheDocument();

    // Remove approved app
    await user.click(screen.getByRole('button', { name: /Remove notepad/i }));
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('computer_set_allowed_apps', {
        apps: [],
      });
    });
    expect(screen.queryByText('notepad')).not.toBeInTheDocument();

    // Test Screenshot preview
    await user.click(screenshotBtn);
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('computer_capture_screenshot');
    });
    expect(await screen.findByText(/Active window: Notepad - notes\.txt/i)).toBeInTheDocument();
    const img = screen.getByAltText(/Captured desktop screenshot preview/i);
    expect(img).toHaveAttribute('width', '1280');
    expect(img).toHaveAttribute('height', '720');
  });
});
