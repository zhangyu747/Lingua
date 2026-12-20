import type { PluginRpc, PluginStatus, PluginAction, Progress } from './pluginTypes';
export type ProviderId = 'bing' | 'openai' | 'microsoft' | 'deepl' | 'google' | 'aliyun';
export type ServiceAction = 'status' | 'start' | 'stop' | 'restart';
export type OutgoingMode = 'off' | 'translation' | 'bilingual';
export type DisplayMode = 'bilingual' | 'translation_only';
export type Empty = Record<string, never>;

export interface AppError { code: string; message: string; status: number | null }
export interface ServiceStatus {
  state: 'running' | 'stopped' | 'failed' | 'port_occupied';
  httpPort: number; httpsPort: number;
  httpsState: 'running' | 'starting' | 'stopped' | 'certificate_missing' | 'unavailable' | 'port_occupied';
  managed: boolean; pid: number | null; gamePortMode: boolean; error: AppError | null;
}
export interface ProviderSettings {
  models?:string[]; id: ProviderId; label: string; requiresKey: boolean; hasApiKey: boolean;
  baseUrl: string | null; model: string | null; endpoint: string | null; region: string | null;
}
export interface ModelPrice { inputPerMillion: number; outputPerMillion: number; cachedInputPerMillion?: number }
export interface Pricing { currency: string; models: Record<string, ModelPrice> }
export interface Config {
  primary: ProviderId; fallbacks: ProviderId[]; providers: ProviderSettings[];
  autoTest?:boolean; timeoutMs: number; parallel: boolean; incomingLanguage: string; outgoingLanguage: string;
  outgoingMode: OutgoingMode; displayMode: DisplayMode; pricing: Pricing;
}
export interface ConfigPatch extends Partial<Omit<Config, 'providers'>> {
  reference?:import('./Speech').Options; providerSettings?: {protocol?:string; id: Exclude<ProviderId, 'bing'>; apiKey?: string | null; baseUrl?: string;
    model?: string; endpoint?: string; region?: string };
}
export interface TermInput { en: string; zh: string; category: string; aliases?: { en: string[]; zh: string[] } }
export interface Term extends TermInput {
  id: string; status: 'official' | 'community' | 'custom'; ambiguous: boolean; source: string[];
  owners?: string[]; notes?: string;
}
export interface LexiconMeta { version: string; revision: string; count: number; defaultCount: number; customCount: number; categories: Record<string, number> }
export interface LexiconQuery { query?: string; category?: string; customOnly?: boolean; offset?: number; limit?: number }
export interface LexiconPage { entries: Term[]; total: number; offset: number; limit: number }
export interface LexiconDocument { schemaVersion: 1; entries: (TermInput & { id?: string })[] }

export interface EngineStats {
  successRate?:number|null; requests: number; success: number; failure: number; canceled: number; selected: number; parallelWins: number;
  lastMs: number | null; last20AverageMs: number | null; p95Ms: number | null;
}
export interface SendPolicy {
  strategy: 'natural-compact-v1'; units: 'utf16'; limit: number; confirmedServerLimit: null; split: false; retry: false;
}
export type RangeId='today'|'yesterday'|'7d'|'30d'|'all'
export type Day={date:string;known:boolean;legacy:number;translations:number|null;successRate:number|null;averageMs:number|null;tokens:number|null}
export type Startup={login:boolean;autoService:boolean;conflict:boolean;preview:boolean}
export interface Statistics { estimates?:import('./Usage').Estimates;
  range?:RangeId;series?:Day[];countOnly?:number;unknownDays?:number;legacyRequests?:number;measured?:number;
  today?: number; successes: number; successRate: number | null; fallbacks: number; storageError: 'stats_write_failed' | 'stats_unreadable' | null;
  longText: { compressions: number; overflowFailures: number; latest: null | {
    stage: 'validated' | 'outbound_overflow' | 'incomplete_output' | 'unsafe_output' | 'provider_timeout' | 'provider_failed';
    input: number; output: number | null; budget: number; compact: boolean;
  } };
  since: string; translations: number; failures: number; coalesced: number; bingFallbacks: number;
  latestResult: { engine: ProviderId | 'deepseek' | null; route: 'cache' | 'shared' | 'parallel' | 'fallback' | 'dictionary' | 'primary'; elapsedMs: number } | null;
  latency: { averageMs?:number|null; lastMs: number | null; last20AverageMs: number | null; p95Ms: number | null; samples: number };
  cache: { hits: number; misses: number; hitRate: number | null };
  engines: Partial<Record<ProviderId | 'deepseek', EngineStats>>;
  usage: { model: string; samples: number; inputTokens: number | null; outputTokens: number | null;
    totalTokens: number | null; estimated: number | null; pricedResponses: number }[];
  cost: { currency: string; estimate: number | null; pricedResponses: number; estimated: true };
}
export interface GameStatus {
  steamPath: string | null; gamePath: string | null; running: boolean | null; installedVpk: string | null;
  build: string | null; clientVersion: string | null; knownBuild: string; versionChanged: boolean | null;
  condebug: boolean | null; searchPaths: { addons: boolean; mod: boolean; write: boolean } | null;
  issues: string[];
}
export interface Overview {
  version: string; engine: ProviderId | 'deepseek' | null; primary: ProviderId | null; fallbacks: ProviderId[];
  configured: boolean; parallel: boolean; policy: SendPolicy;
  connections?: Partial<Record<ProviderId, NonNullable<Overview["connection"]>>>;
  connection: null | { provider: ProviderId; pending?:boolean; elapsedMs?:number; ok: boolean; code: string | null; at: string };
  plugin: PluginStatus; progress: Progress; actions: Record<PluginAction, string | null>;
}
export interface Diagnostics extends Pick<Overview, 'version' | 'engine' | 'connection' | 'policy'> {
  generated: string; os: string; bridge: 'running'; errors: { at: string; code: string }[];
  plugin: Pick<PluginStatus, 'build' | 'clientVersion' | 'status' | 'compatibility' | 'integrity' | 'issues' | 'condebug' | 'running' | 'steamRunning'>;
  statistics: Pick<Statistics,'translations' | 'successes' | 'failures' | 'successRate' | 'latency' | 'cache' | 'coalesced' | 'longText' | 'storageError'>;
}
export type Change = 'cache.clear' | 'stats.reset' | 'service' | 'config.save' | 'config.test' | 'lexicon.add' | 'lexicon.update' | 'lexicon.remove' |
  'lexicon.reset' | 'lexicon.import' | 'lexicon.reload' | 'game.discover' | 'game.select' | 'plugin.install' | 'plugin.repair' | 'plugin.uninstall' | 'plugin.recover';
import type {SpeechRpc as importSpeech} from "./Speech"
export interface Rpc extends PluginRpc, importSpeech {
  'system.overview': [Empty, Overview]; 'diagnostics.get': [Empty, Diagnostics];
  'system.ping': [Empty, { protocol: 1 }];
  'config.defaults': [Empty, Config]; 'config.get': [Empty, Config]; 'config.save': [ConfigPatch, Config];
  'config.test': [{ provider: ProviderId; text: string }, { provider: ProviderId; translation: string; elapsedMs: number }];
  'lexicon.meta': [Empty, LexiconMeta]; 'lexicon.list': [LexiconQuery, LexiconPage];
  'lexicon.add': [{ term: TermInput }, Term]; 'lexicon.update': [{ id: string; term: TermInput }, Term];
  'lexicon.remove': [{ id: string }, LexiconMeta]; 'lexicon.export': [Empty, LexiconDocument];
  'lexicon.import': [{ data: LexiconDocument; mode: 'merge' | 'replace' }, LexiconMeta];
  'lexicon.reset': [Empty, LexiconMeta]; 'lexicon.reload': [Empty, LexiconMeta];
  'stats.get': [{range?:RangeId;series?:boolean}, Statistics];
  'cache.clear':[{confirmed:true},{cleared:number}]; 'stats.reset':[{confirmed:true},{reset:true}]; 'game.get': [Empty, GameStatus];
}

export interface DesktopClient {
  readonly mock: boolean;
  exportDiagnostics(): Promise<string>;
  onChange(handler: (event: Change) => void): Promise<() => void>;
  service(action: ServiceAction): Promise<ServiceStatus>;
  rpc<K extends keyof Rpc>(method: K, params: Rpc[K][0]): Promise<Rpc[K][1]>;
  chooseGameDirectory(): Promise<string | null>;
}
