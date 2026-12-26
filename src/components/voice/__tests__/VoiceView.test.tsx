import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import { VoiceView } from '../VoiceView';
import { useAppStore } from '../../../store/useAppStore';

describe('VoiceView', () => {
  beforeEach(() => {
    cleanup();
    useAppStore.setState({
      activeTab: 'voice',
      activeModel: null,
      voiceStatus: null,
      voiceUseBrowserSpeech: false,
      voiceSelectedProfile: 'alba',
      voiceTranscript: [],
    });
  });

  it('renders setup screen with 15 voices, install button, disk summary, and disclosure', async () => {
    const user = userEvent.setup();
    render(<VoiceView />);

    expect(screen.getByTestId('workspace-voice')).toBeInTheDocument();
    expect(
      screen.getByText(/Speak with the chat model you picked and hear it answer/i),
    ).toBeInTheDocument();

    const select = screen.getByLabelText('Voice profile');
    const options = within(select).getAllByRole('option');
    expect(options).toHaveLength(15);
    expect(options[0]).toHaveTextContent(/Alba/i);
    expect(options[14]).toHaveTextContent(/Vera/i);

    expect(screen.getByRole('button', { name: 'Install' })).toBeInTheDocument();
    expect(screen.getByText('~696 MB')).toBeInTheDocument();
    expect(screen.getByText('~2.0 GB')).toBeInTheDocument();
    expect(screen.getByText(/Free space/i)).toBeInTheDocument();

    const disclosureBtn = screen.getByRole('button', { name: /What is downloaded/i });
    expect(disclosureBtn).toHaveAttribute('aria-expanded', 'false');
    await user.click(disclosureBtn);
    expect(disclosureBtn).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/ggml-base\.en\.bin/i)).toBeInTheDocument();
  });

  it('switches to active voice conversation stage on Use Browser Speech Now', async () => {
    const user = userEvent.setup();
    render(<VoiceView />);

    await user.click(screen.getByRole('button', { name: /Use Browser Speech Now/i }));

    expect(screen.getByTestId('voice-active-stage')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Listening' })).toBeInTheDocument();
  });
});
