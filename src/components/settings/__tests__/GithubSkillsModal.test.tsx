import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { GithubSkillsModal } from '../GithubSkillsModal';
import * as ipc from '../../../lib/ipc';
import type { AgentSkillRecord, GithubRepoPreview, McpServerRecord } from '../../../types/kiln';

describe('GithubSkillsModal', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const samplePreview: GithubRepoPreview = {
    repoId: 'anthropics/skills',
    branch: 'main',
    skills: [
      {
        name: 'PDF Toolkit',
        description: 'Extract text and merge PDF files safely.',
        path: 'skills/pdf/SKILL.md',
        rawUrl: 'https://raw.githubusercontent.com/anthropics/skills/main/skills/pdf/SKILL.md',
        contentPreview: '# PDF Toolkit\nFollow these steps to inspect PDFs.',
      },
    ],
    mcpPlugin: {
      name: 'playwright-mcp',
      packageName: '@playwright/mcp',
      command: 'npx',
      args: ['-y', '@playwright/mcp'],
      description: 'Playwright browser automation MCP server.',
    },
  };

  it('inspects a GitHub repo and lists discovered skills and MCP plugin', async () => {
    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd) => {
      if (cmd === 'github_inspect_repo') return samplePreview;
      return null;
    });
    const user = userEvent.setup();

    render(<GithubSkillsModal inline />);

    const input = screen.getByLabelText(/GitHub repository URL/i);
    await user.type(input, 'anthropics/skills');
    await user.click(screen.getByRole('button', { name: /Inspect Repo/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('github_inspect_repo', {
        url: 'anthropics/skills',
      });
    });

    expect(await screen.findByText('PDF Toolkit')).toBeInTheDocument();
    expect(screen.getByText('skills/pdf/SKILL.md')).toBeInTheDocument();
    expect(screen.getByText('playwright-mcp')).toBeInTheDocument();
    expect(screen.getByText('npx -y @playwright/mcp')).toBeInTheDocument();
  });

  it('installs a discovered skill via github_install_skill and shows Installed badge', async () => {
    const installedSkill: AgentSkillRecord = {
      id: 'skill-pdf-1',
      name: 'PDF Toolkit',
      description: 'Extract text and merge PDF files safely.',
      content: '# PDF Toolkit',
      enabled: true,
      createdAt: 1700000000000,
    };
    const onSkillInstalled = vi.fn();

    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd) => {
      if (cmd === 'github_inspect_repo') return samplePreview;
      if (cmd === 'github_install_skill') return installedSkill;
      return null;
    });
    const user = userEvent.setup();

    render(<GithubSkillsModal inline onSkillInstalled={onSkillInstalled} />);

    await user.type(screen.getByLabelText(/GitHub repository URL/i), 'anthropics/skills');
    await user.click(screen.getByRole('button', { name: /Inspect Repo/i }));

    const installBtn = await screen.findByRole('button', { name: /^Install Skill$/i });
    await user.click(installBtn);

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('github_install_skill', {
        rawUrl: 'https://raw.githubusercontent.com/anthropics/skills/main/skills/pdf/SKILL.md',
        fallbackName: 'PDF Toolkit',
      });
    });

    expect(await screen.findByText('Installed')).toBeInTheDocument();
    expect(onSkillInstalled).toHaveBeenCalledWith(installedSkill);
  });

  it('installs a discovered MCP plugin via github_install_mcp_plugin', async () => {
    const installedMcp: McpServerRecord = {
      id: 'mcp-1',
      name: 'playwright-mcp',
      command: 'npx',
      argsJson: '["-y","@playwright/mcp"]',
      envJson: '{}',
      enabled: true,
    };
    const onMcpInstalled = vi.fn();

    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd) => {
      if (cmd === 'github_inspect_repo') return samplePreview;
      if (cmd === 'github_install_mcp_plugin') return installedMcp;
      return null;
    });
    const user = userEvent.setup();

    render(<GithubSkillsModal inline onMcpInstalled={onMcpInstalled} />);

    await user.type(screen.getByLabelText(/GitHub repository URL/i), 'anthropics/skills');
    await user.click(screen.getByRole('button', { name: /Inspect Repo/i }));

    const installPluginBtn = await screen.findByRole('button', { name: /^Install Plugin$/i });
    await user.click(installPluginBtn);

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('github_install_mcp_plugin', {
        name: 'playwright-mcp',
        command: 'npx',
        args: ['-y', '@playwright/mcp'],
      });
    });

    expect(await screen.findByText('Installed')).toBeInTheDocument();
    expect(onMcpInstalled).toHaveBeenCalledWith(installedMcp);
  });
});
