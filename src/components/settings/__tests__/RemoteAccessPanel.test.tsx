import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import QRCode from 'qrcode';
import { RemoteAccessPanel } from '../RemoteAccessPanel';
import * as ipc from '../../../lib/ipc';
import type {
  RemoteAccessStatus,
  RemotePreferences,
  VoiceSpeechPreferences,
} from '../../../types/kiln';

describe('RemoteAccessPanel', () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.spyOn(QRCode, 'toDataURL').mockImplementation(
      (async () =>
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=') as unknown as typeof QRCode.toDataURL,
    );
  });

  it('renders OFF by default, starts server with QR & passcode, rotates passcode, and revokes a device', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);

    let currentStatus: RemoteAccessStatus = {
      running: false,
      port: 11435,
      lanUrl: 'http://192.168.1.50:11435',
      tunnelUrl: null,
      tunnelRunning: false,
      cloudflaredAvailable: false,
      passcode: '',
      connectedDevices: [],
    };

    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'remote_get_status') {
        return currentStatus;
      }
      if (cmd === 'remote_start') {
        const port = (args?.port as number) ?? 11435;
        currentStatus = {
          ...currentStatus,
          running: true,
          port,
          lanUrl: `http://192.168.1.50:${port}`,
          passcode: '482913',
          connectedDevices: [],
        };
        return currentStatus;
      }
      if (cmd === 'remote_rotate_passcode') {
        currentStatus = {
          ...currentStatus,
          passcode: '739104',
          connectedDevices: [
            {
              id: 'dev-1',
              deviceName: 'Pixel 9',
              pairedAt: 1700000000000,
              lastSeenAt: 1700000005000,
              remoteIp: '192.168.1.88',
            },
          ],
        };
        return currentStatus;
      }
      if (cmd === 'remote_revoke_device') {
        const deviceId = args?.deviceId as string;
        currentStatus = {
          ...currentStatus,
          connectedDevices: currentStatus.connectedDevices.filter((d) => d.id !== deviceId),
        };
        return currentStatus;
      }
      return currentStatus;
    });

    const user = userEvent.setup();
    render(<RemoteAccessPanel />);

    // Default OFF state
    expect(await screen.findByText('Off')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Enable Remote Access/i })).toBeInTheDocument();
    expect(screen.queryByTestId('remote-passcode')).not.toBeInTheDocument();

    // Click Enable -> calls remote_start, renders LAN URL, 6-digit passcode, QR image, empty state
    await user.click(screen.getByRole('button', { name: /Enable Remote Access/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('remote_start', { port: 11435 });
    });

    expect(await screen.findByTestId('remote-active-url')).toHaveTextContent(
      'http://192.168.1.50:11435',
    );
    expect(screen.getByTestId('remote-passcode')).toHaveTextContent('482913');
    const qrImg = await screen.findByAltText(/Scan to open Kiln Remote on your phone/i);
    expect(qrImg).toHaveAttribute('width', '160');
    expect(qrImg).toHaveAttribute('height', '160');
    expect(
      screen.getByText(/No phones paired yet\. Scan the QR code and enter the 6-digit passcode\./i),
    ).toBeInTheDocument();

    // Rotate passcode -> calls remote_rotate_passcode and updates passcode
    await user.click(screen.getByRole('button', { name: /New Passcode/i }));
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('remote_rotate_passcode', { revokeExisting: false });
    });
    expect(await screen.findByTestId('remote-passcode')).toHaveTextContent('739104');

    // Connected device is listed; clicking Revoke calls remote_revoke_device
    expect(await screen.findByText('Pixel 9')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Revoke$/i }));
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith('remote_revoke_device', { deviceId: 'dev-1' });
    });
    expect(screen.queryByText('Pixel 9')).not.toBeInTheDocument();
  });

  it('renders Speech Settings controls and persists changes via voice_save_preferences', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);

    const speechPrefs: VoiceSpeechPreferences = {
      dictationEngine: 'faster-whisper',
      ttsEngine: 'voice',
      talkMode: 'hands-free',
      micThreshold: 0,
      dontListenWhileSpeaking: true,
      enableReadAloud: false,
      selectedMicId: 'default',
      piperVoice: 'alba',
    };

    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'voice_get_preferences') return speechPrefs;
      if (cmd === 'voice_save_preferences') return args?.prefs;
      if (cmd === 'remote_get_status') {
        return {
          running: false,
          port: 11435,
          lanUrl: 'http://127.0.0.1:11435',
          tunnelUrl: null,
          tunnelRunning: false,
          cloudflaredAvailable: false,
          passcode: '',
          connectedDevices: [],
        } satisfies RemoteAccessStatus;
      }
      return null;
    });

    const user = userEvent.setup();
    render(<RemoteAccessPanel />);

    expect(await screen.findByText('Speech Settings')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'faster-whisper' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Parakeet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hands-free' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'Push-to-talk' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Microphone threshold/i)).toHaveValue('0');
    expect(screen.getByTestId('mic-threshold-value')).toHaveTextContent('Off');

    const readAloudCheckbox = screen.getByLabelText(/Enable read-aloud/i);
    expect(readAloudCheckbox).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Parakeet' }));
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        'voice_save_preferences',
        expect.objectContaining({
          prefs: expect.objectContaining({ dictationEngine: 'parakeet' }),
        }),
      );
    });

    await user.click(readAloudCheckbox);
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        'voice_save_preferences',
        expect.objectContaining({
          prefs: expect.objectContaining({ enableReadAloud: true }),
        }),
      );
    });
  });

  it('renders Remote Permissions OFF by default and invokes remote_save_preferences on changes', async () => {
    vi.spyOn(ipc, 'isTauriRuntime').mockReturnValue(true);

    const defaultRemotePrefs: RemotePreferences = {
      phoneTabName: 'Kiln Remote',
      shareNewChatsWithPhones: false,
      permissions: {
        filesystemAccess: false,
        downloadsAndInstalls: false,
        processControl: false,
        shellAndCodeExecution: false,
        createMedia: false,
      },
      defaultPhoneCapabilities: ['chat'],
    };

    const invokeSpy = vi.spyOn(ipc, 'invokeCommand').mockImplementation(async (cmd, args) => {
      if (cmd === 'remote_get_preferences') return defaultRemotePrefs;
      if (cmd === 'remote_save_preferences') return args?.prefs;
      if (cmd === 'remote_get_status') {
        return {
          running: false,
          port: 11435,
          lanUrl: 'http://127.0.0.1:11435',
          tunnelUrl: null,
          tunnelRunning: false,
          cloudflaredAvailable: false,
          passcode: '',
          connectedDevices: [],
        } satisfies RemoteAccessStatus;
      }
      return null;
    });

    const user = userEvent.setup();
    render(<RemoteAccessPanel />);

    expect(await screen.findByText('Remote Preferences & Permissions')).toBeInTheDocument();

    const fsToggle = screen.getByLabelText('Filesystem Access');
    const dlToggle = screen.getByLabelText('Downloads & Installs');
    const procToggle = screen.getByLabelText('Process Control');
    const shellToggle = screen.getByLabelText('Shell & Code Execution');
    const createToggle = screen.getByLabelText('Create');

    expect(fsToggle).not.toBeChecked();
    expect(dlToggle).not.toBeChecked();
    expect(procToggle).not.toBeChecked();
    expect(shellToggle).not.toBeChecked();
    expect(createToggle).not.toBeChecked();

    await user.click(createToggle);
    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        'remote_save_preferences',
        expect.objectContaining({
          prefs: expect.objectContaining({
            permissions: expect.objectContaining({ createMedia: true }),
          }),
        }),
      );
    });

    const tabInput = screen.getByLabelText(/Tab name on your phone/i);
    await user.clear(tabInput);
    await user.type(tabInput, 'Workshop Phone');
    await user.click(screen.getByRole('button', { name: /Save Preferences/i }));

    await waitFor(() => {
      expect(invokeSpy).toHaveBeenCalledWith(
        'remote_save_preferences',
        expect.objectContaining({
          prefs: expect.objectContaining({ phoneTabName: 'Workshop Phone' }),
        }),
      );
    });
  });
});
