import type { PluginStatus, PluginAction, Progress } from './pluginTypes';
import type { Overview, Change, Config, ConfigPatch, DesktopClient, GameStatus, LexiconDocument, LexiconMeta,
  LexiconQuery, Rpc, ServiceStatus, Statistics, Term, TermInput } from './contracts';

let status: ServiceStatus = { state: 'running', managed: true, pid: 1, httpPort: 18871,
  httpsPort: 18872, httpsState: 'running', gamePortMode: false, error: null };
let config: Config = { primary: 'openai', fallbacks: ['bing'], timeoutMs: 15000, parallel: false,
  incomingLanguage: 'zh-Hans', outgoingLanguage: 'en', outgoingMode: 'translation', displayMode: 'bilingual',
  pricing: { currency: 'USD', models: {} }, providers: [
    { id: 'openai', label: 'OpenAI 兼容', requiresKey: true, hasApiKey: false, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', endpoint: null, region: null },
    { id: 'bing', label: 'Bing', requiresKey: false, hasApiKey: false, baseUrl: null, model: null, endpoint: null, region: null },
  ] };
const defaults: Term[] = [{ id: 'hero_mina', en: 'Mina', zh: '米娜', category: 'hero', source: ['fixture'],
  aliases: { en: [], zh: [] }, status: 'official', ambiguous: true }];
let custom: Term[] = [];
let revision = 1;
const terms = () => [...defaults, ...custom];
function meta(): LexiconMeta {
  const categories: Record<string, number> = {};
  for (const term of terms()) categories[term.category] = (categories[term.category] || 0) + 1;
  return { version: 'demo', revision: String(revision), count: terms().length, defaultCount: defaults.length, customCount: custom.length, categories };
}
const fixtureStats: Statistics = { storageError: null, successes: 0, successRate: null, fallbacks: 0,
  longText: { compressions: 0, overflowFailures: 0, latest: null }, since: new Date(0).toISOString(), translations: 0, failures: 0, coalesced: 0,
  bingFallbacks: 0, latestResult: null, latency: { lastMs: null, last20AverageMs: null, p95Ms: null, samples: 0 },
  cache: { hits: 0, misses: 0, hitRate: null }, engines: {}, usage: [],
  cost: { currency: 'USD', estimate: null, pricedResponses: 0, estimated: true } };
const fixtureGame: GameStatus = { steamPath: 'C:/Steam', gamePath: 'C:/Steam/steamapps/common/Deadlock', running: false,
  installedVpk: 'C:/Steam/steamapps/common/Deadlock/game/citadel/addons/pak01_dir.vpk', clientVersion: '6913',
  build: '27334807', knownBuild: '27334807', versionChanged: false, condebug: true,
  searchPaths: { addons: true, mod: true, write: true }, issues: [] };

const plugin: PluginStatus = { ...fixtureGame, integrity: 'match', mode: 'simulation', status: 'ready', pending: false,
  lastError: null, assetOk: true, steamRunning: false, ownership: 'lingua', accountConfirmed: true,
  launchEditable: true, recommendedOption: '-condebug', detectedVersion: '1.2.5-6726-btipc14-15',
  pluginVersion: '1.2.5-6726-btipc14-15', otherMods: [], compatibility: 'known', verifiedInGame: false };
let operation: Progress = { state: 'idle', completed: 0, total: 0, message: '尚未执行' };
let preview: { action: PluginAction; id: string } | undefined;
function customTerm(input: TermInput, id: string = crypto.randomUUID()): Term {
  return { ...input, id, source: ['mock'], status: 'custom', ambiguous: true };
}

const watchers = new Set<(change: Change) => void>();
let connection: Overview['connection'] = null;
function overview(): Overview {
  return { version: '1.2.1', engine: config.primary, primary: config.primary, fallbacks: config.fallbacks,
    configured: config.providers.some(p => p.id === config.primary && (!p.requiresKey || p.hasApiKey)),
    parallel: config.parallel, policy: { strategy: 'natural-compact-v1', units: 'utf16', limit: 400, split: false, retry: false, confirmedServerLimit: null },
    connection, plugin, progress: operation, actions: { install: plugin.installedVpk ? 'no_change' : null, repair: plugin.installedVpk ? 'no_change' : null, uninstall: plugin.installedVpk ? null : 'not_owned' } };
}
export const mockClient: DesktopClient = {
  mock: true,
  async exportDiagnostics() { return '模拟预览，不写入文件'; },
  async onChange(handler) { watchers.add(handler); return () => { watchers.delete(handler); }; },
  async chooseGameDirectory() { return fixtureGame.gamePath; },
  async service(action) {
    if (action !== 'status') {
      const running = action !== 'stop';
      status = { ...status, state: running ? 'running' : 'stopped', managed: running,
        pid: running ? 1 : null, httpsState: running ? 'running' : 'stopped' };
    }
    if (action !== 'status') watchers.forEach(fn => fn('service'));
    return status;
  },
  async rpc<K extends keyof Rpc>(method: K, params: Rpc[K][0]): Promise<Rpc[K][1]> {
    if (!status.managed) throw { code: 'service_stopped', message: '模拟服务已停止', status: null };
    let result: unknown;
    switch (method) {
      case 'system.ping': result = { protocol: 1 }; break;
      case 'system.overview': result = overview(); break;
      case 'diagnostics.get': {
        const { version, engine, policy } = overview();
        const { build, clientVersion, status: pluginState, compatibility, integrity, issues, condebug, running, steamRunning } = plugin;
        result = { version, engine, policy, connection, generated: new Date().toISOString(), os: 'simulation', bridge: 'running',
          errors: [], plugin: { build, clientVersion, status: pluginState, compatibility, integrity, issues, condebug, running, steamRunning }, statistics: fixtureStats }; break;
      }
      case 'config.defaults': case 'config.get': result = config; break;
      case 'config.save': { connection = null;
        const { providerSettings, ...patch } = params as ConfigPatch;
        const providers = config.providers.map(provider => {
          if (!providerSettings || provider.id !== providerSettings.id) return provider;
          const { apiKey, ...fields } = providerSettings;
          return { ...provider, ...fields, hasApiKey: apiKey === undefined ? provider.hasApiKey : Boolean(apiKey) };
        });
        config = { ...config, ...patch, providers };
        result = config;
        break;
      }
      case 'config.test': connection = { ok: true, code: null, at: new Date().toISOString(), provider: (params as Rpc['config.test'][0]).provider }; result = { provider: (params as Rpc['config.test'][0]).provider, translation: '模拟译文', elapsedMs: 120 }; break;
      case 'lexicon.meta': result = meta(); break;
      case 'lexicon.list': {
        const { category, query = '', customOnly, offset = 0, limit = 50 } = params as LexiconQuery;
        const rows = (customOnly ? custom : terms()).filter(x => (!category || x.category === category) &&
          [x.en, x.zh, ...(x.aliases?.en ?? []), ...(x.aliases?.zh ?? [])].some(term => term.toLowerCase().includes(query.toLowerCase())));
        result = { total: rows.length, entries: rows.slice(offset, offset + limit), offset, limit };
        break;
      }
      case 'lexicon.add': {
        const term = customTerm((params as { term: TermInput }).term);
        custom = [...custom, term]; revision++; result = term; break;
      }
      case 'lexicon.update': {
        const { id, term } = params as Rpc['lexicon.update'][0];
        const update = customTerm(term, id);
        custom = custom.map(x => x.id === id ? update : x); revision++; result = update; break;
      }
      case 'lexicon.remove': custom = custom.filter(term => term.id !== (params as { id: string }).id); revision++; result = meta(); break;
      case 'lexicon.export': result = { schemaVersion: 1, entries: custom } satisfies LexiconDocument; break;
      case 'lexicon.import': {
        const { mode, data } = params as Rpc['lexicon.import'][0];
        custom = [...(mode === 'merge' ? custom : []), ...data.entries.map(term => customTerm(term))];
        revision++; result = meta(); break;
      }
      case 'lexicon.reset': custom = []; revision++; result = meta(); break;
      case 'lexicon.reload': result = meta(); break;
      case 'cache.clear': result={cleared:0}; break;
      case 'stats.reset': result={reset:true}; break;
      case 'stats.get': result = {...fixtureStats,range:(params as Rpc['stats.get'][0]).range||'all',series:[]}; break;
      case 'game.get': case 'game.discover': case 'game.select': case 'plugin.status': case 'plugin.rescan':
      case 'plugin.recover': result = { ...plugin }; break;
      case 'game.version': result = { build: plugin.build, clientVersion: plugin.clientVersion }; break;
      case 'plugin.version': result = { resource: plugin.pluginVersion, installed: plugin.detectedVersion }; break;
      case 'plugin.compatibility': result = { compatibility: plugin.compatibility, issues: plugin.issues, verifiedInGame: false }; break;
      case 'plugin.preview': {
        const { action } = params as Rpc['plugin.preview'][0];
        preview = { action, id: crypto.randomUUID() };
        result = { ...preview, warnings: ['模拟数据，仅供预览'], writable: true,
          steps: [{ kind: action === 'uninstall' ? 'delete' : 'write', label: '模拟插件操作', file: fixtureGame.installedVpk }] };
        break;
      }
      case 'plugin.install': case 'plugin.repair': case 'plugin.uninstall': {
        const confirmation = params as Rpc['plugin.install'][0];
        if (!preview || preview.id !== confirmation.id || !confirmation.confirmed || method !== 'plugin.' + preview.action) throw new Error('请重新预览');
        const remove = method === 'plugin.uninstall';
        plugin.status = remove ? 'not_installed' : 'ready';
        plugin.ownership = remove ? 'none' : 'lingua';
        plugin.integrity = remove ? 'missing' : 'match';
        plugin.detectedVersion = remove ? null : plugin.pluginVersion;
        plugin.installedVpk = remove ? null : fixtureGame.installedVpk;
        plugin.condebug = !remove;
        plugin.searchPaths = { addons: !remove, mod: !remove, write: !remove };
        plugin.issues = remove ? ['not_installed'] : [];
        operation = { ...preview, state: 'done', completed: 1, total: 1, message: '模拟操作完成' };
        preview = undefined; result = operation; break;
      }
      case 'plugin.progress': case 'plugin.result': result = operation; break;
    }
    if (/\.(save|test|add|update|remove|reset|import|reload|discover|select|install|repair|uninstall|recover)$/.test(method))
      watchers.forEach(fn => fn(method as Change));
    return result as Rpc[K][1];
  },
};
