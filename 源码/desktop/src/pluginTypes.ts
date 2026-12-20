import type { GameStatus } from './contracts';

export type PluginAction = 'install' | 'repair' | 'uninstall';
export interface PluginStatus extends GameStatus {
  mode: 'live' | 'simulation' | 'read-only';
  integrity: 'unknown' | 'match' | 'missing' | 'mismatch';
  status: string; pending: boolean; lastError: string | null;
  legacy?: boolean; canRestore?: boolean; assetOk: boolean; steamRunning: boolean | null; ownership: 'lingua' | 'existing' | 'none';
  accountConfirmed: boolean; launchEditable: boolean; recommendedOption: string;
  detectedVersion: string | null; pluginVersion: string; otherMods: string[];
  compatibility: 'known' | 'unknown'; verifiedInGame: boolean;
}
export interface Preview {
  restore?: boolean; id: string; action: PluginAction; writable: boolean; warnings: string[];
  steps: { kind: 'record' | 'mkdir' | 'rmdir' | 'write' | 'delete'; label: string; file: string }[];
}
export interface Progress {
  id?: string; action?: PluginAction; state: 'idle' | 'running' | 'failed' | 'done';
  completed: number; total: number; message: string; code?: string;
}
type Empty = Record<string, never>;
type Confirm = { id: string; confirmed: true };
export interface PluginRpc {
  'game.discover': [Empty, PluginStatus];
  'game.select': [{ path: string }, PluginStatus];
  'game.version': [Empty, Pick<PluginStatus, 'build' | 'clientVersion'>];
  'plugin.status': [Empty, PluginStatus];
  'plugin.rescan': [Empty, PluginStatus];
  'plugin.version': [Empty, { resource: string; installed: string | null }];
  'plugin.compatibility': [Empty, Pick<PluginStatus, 'compatibility' | 'issues' | 'verifiedInGame'>];
  'plugin.preview': [{ action: PluginAction; restore?: boolean }, Preview];
  'plugin.install': [Confirm, Progress];
  'plugin.uninstall': [Confirm, Progress];
  'plugin.repair': [Confirm, Progress];
  'plugin.progress': [Empty, Progress];
  'plugin.result': [Empty, Progress];
  'plugin.recover': [{ confirmed: true }, PluginStatus];
}
