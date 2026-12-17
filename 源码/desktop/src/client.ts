import { listen } from '@tauri-apps/api/event';
import type { Change, Overview, ServiceStatus } from './contracts';
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { DesktopClient } from './contracts';
import { mockClient } from './mocks';

export const client: DesktopClient = isTauri() ? {
  mock: false,
  exportDiagnostics: () => invoke('export_diagnostics'),
  onChange: handler => listen<Change>('lingua:change', event => handler(event.payload)),
  service: action => invoke('service_action', { action }),
  rpc: (method, params) => invoke('desktop_rpc', { method, params }),
  chooseGameDirectory: () => invoke('choose_game_directory'),
} : mockClient;

export async function runtimeStatus(): Promise<{version: string; service: ServiceStatus; overview: Overview | null}> {
  const service = await client.service('status');
  const overview = service.state === 'running' ? await client.rpc('system.overview', {}) : null;
  return { version: overview?.version ?? '1.1.0', service, overview };
}
