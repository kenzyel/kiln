import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function invokeCommand<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (isTauriRuntime()) {
    return invoke<T>(cmd, args);
  }

  // Fallback for jsdom unit tests and browser-only preview mode.
  if (cmd === 'ping') {
    return 'pong' as T;
  }

  throw new Error(`Tauri runtime unavailable for command "${cmd}"`);
}

export async function listenEvent<T>(
  eventName: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const unlisten = await listen<T>(eventName, (event) => {
    handler(event.payload);
  });
  return unlisten;
}
