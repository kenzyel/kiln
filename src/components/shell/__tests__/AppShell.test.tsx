import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import App from '../../../App';
import { useAppStore } from '../../../store/useAppStore';

describe('Kiln AppShell', () => {
  beforeEach(() => {
    cleanup();
    useAppStore.setState({
      activeTab: 'chat',
      sidebarOpen: true,
      theme: 'light',
      activeModel: null,
      telemetry: {
        engineStatus: 'Idle',
        gpuName: 'Detecting GPU',
        vramUsedMb: 0,
        vramTotalMb: 0,
        tokensPerSec: null,
        offlineMode: true,
      },
    });
    document.documentElement.setAttribute('data-theme', 'light');
  });

  it('renders_command_rail_tabs_and_switches_views', async () => {
    const user = userEvent.setup();
    render(<App />);

    const tabNames = ['Chat', 'Code', 'Studio', 'Voice', 'Compare', 'Benchmark', 'Models', 'Settings'];
    for (const name of tabNames) {
      expect(screen.getByRole('tab', { name })).toBeInTheDocument();
    }

    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('telemetry-bar')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Studio' }));
    expect(screen.getByRole('tab', { name: 'Studio' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('workspace-studio')).toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: /studio lanes/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Arahan video')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Voice' }));
    expect(screen.getByRole('tab', { name: 'Voice' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('workspace-voice')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Compare' }));
    expect(screen.getByRole('tab', { name: 'Compare' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('workspace-compare')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Benchmark' }));
    expect(screen.getByRole('tab', { name: 'Benchmark' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('workspace-benchmark')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Code' }));
    expect(screen.getByRole('tab', { name: 'Code' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('workspace-code')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Models' }));
    expect(screen.getByRole('tab', { name: 'Models' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('workspace-models')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Settings' }));
    expect(screen.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('workspace-settings')).toBeInTheDocument();
  });

  it('toggles_contextual_sidebar_via_button_and_ctrl_b', async () => {
    const user = userEvent.setup();
    render(<App />);

    const toggleBtn = screen.getByRole('button', { name: /toggle sidebar/i });
    const sidebar = screen.getByTestId('contextual-sidebar');

    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(sidebar).toHaveAttribute('data-open', 'true');

    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(sidebar).toHaveAttribute('data-open', 'false');

    await user.keyboard('{Control>}b{/Control}');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    expect(sidebar).toHaveAttribute('data-open', 'true');

    await user.keyboard('{Control>}b{/Control}');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    expect(sidebar).toHaveAttribute('data-open', 'false');
  });

  it('toggles_light_and_dark_theme', async () => {
    const user = userEvent.setup();
    render(<App />);

    expect(document.documentElement).toHaveAttribute('data-theme', 'light');

    const themeBtn = screen.getByRole('button', { name: /switch to dark theme/i });
    await user.click(themeBtn);
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');

    const lightBtn = screen.getByRole('button', { name: /switch to light theme/i });
    await user.click(lightBtn);
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
  });

  it('moves_focus_and_active_tab_across_command_rail_with_arrow_keys', async () => {
    const user = userEvent.setup();
    render(<App />);

    const chatTab = screen.getByRole('tab', { name: 'Chat' });
    const codeTab = screen.getByRole('tab', { name: 'Code' });
    const studioTab = screen.getByRole('tab', { name: 'Studio' });

    expect(chatTab).toHaveAttribute('tabindex', '0');
    expect(codeTab).toHaveAttribute('tabindex', '-1');

    chatTab.focus();
    await user.keyboard('{ArrowRight}');
    expect(codeTab).toHaveFocus();
    expect(codeTab).toHaveAttribute('aria-selected', 'true');
    expect(codeTab).toHaveAttribute('tabindex', '0');

    await user.keyboard('{ArrowRight}');
    expect(studioTab).toHaveFocus();
    expect(studioTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('workspace-studio')).toBeInTheDocument();
  });
});
