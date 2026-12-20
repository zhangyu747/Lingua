"use strict";

const { performance } = require("node:perf_hooks");

const CACHE_LIMIT = 1000;
const PRIMARY_TTL_MS = 30 * 60 * 1000;
const FALLBACK_TTL_MS = 30 * 1000;

function createTranslationFlow(now = Date.now) {
  const cache = new Map();
  const inFlight = new Map();
  let generation = 0;

  function cached(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt > now()) return entry.result;
    cache.delete(key);
    return null;
  }

  function store(key, result) {
    // Different deadlines can race. A fallback must not displace a good primary result.
    const previous = result.viaFallback ? cached(key) : null;
    if (previous && !previous.viaFallback) return;
    if (!cache.has(key) && cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
    const ttl = result.viaFallback ? FALLBACK_TTL_MS : PRIMARY_TTL_MS;
    cache.set(key, { result, expiresAt: now() + ttl });
  }

  function share(key, budgetMs, operation, onJoin) {
    const epoch = generation;
    const flightKey = JSON.stringify([key, budgetMs, epoch]);
    const existing = inFlight.get(flightKey);
    if (existing) {
      if (!onJoin) return existing;
      onJoin();
      return existing.then(result => ({ ...result, shared: true }));
    }
    const pending = Promise.resolve().then(operation).then(result => {
      if (epoch === generation) store(key, result);
      return result;
    }).finally(() => inFlight.delete(flightKey));
    inFlight.set(flightKey, pending);
    return pending;
  }

  return { cached, share,
    status() {
      let expired=0,bytes=0;
      for(const pair of cache){bytes+=Buffer.byteLength(JSON.stringify(pair));if(pair[1].expiresAt<=now())expired++;}
      return {entries:cache.size,bytes,expired};
    },
    prune(){const before=cache.size;for(const [k,v] of cache)if(v.expiresAt<=now())cache.delete(k);return {cleared:before-cache.size};},
    snapshot() { return [...cache].filter(([,entry])=>entry.expiresAt>now()); },
    restore(entries) { for(const [key,entry] of entries.slice(-CACHE_LIMIT)) if(entry.expiresAt>now()) cache.set(key,entry); },
    clear() { const cleared = cache.size; cache.clear(); generation++; return { cleared }; } };
}

function timeoutError() {
  return Object.assign(new Error("provider_timeout"), { status: 504 });
}

function requestBefore(deadline, translate, groupSignal) {
  const timeoutMs = Math.floor(deadline - performance.now());
  if (timeoutMs <= 0) return Promise.reject(timeoutError());

  const controller = new AbortController();
  const signal = groupSignal ? AbortSignal.any([controller.signal, groupSignal]) : controller.signal;
  let timer;
  let rejectAborted;
  const expiry = new Promise((_, reject) => {
    rejectAborted = () => reject(signal.reason);
    if (signal.aborted) rejectAborted();
    else signal.addEventListener("abort", rejectAborted, { once: true });
    timer = setTimeout(() => controller.abort(timeoutError()), timeoutMs);
  });
  const request = Promise.resolve().then(() => {
    signal.throwIfAborted();
    return translate({ timeoutMs, signal });
  }).then(result => {
    if (performance.now() >= deadline) throw timeoutError();
    return result;
  });
  return Promise.race([request, expiry]).finally(() => {
    clearTimeout(timer);
    signal.removeEventListener("abort", rejectAborted);
  });
}

async function translateWithBudget(timeoutMs, primary, fallbacks, translate, onFallback, parallel = false, external) {
  // Leave time for the bridge response to reach the in-game caller.
  external?.throwIfAborted();
  const returnMargin = Math.min(750, Math.floor(timeoutMs * 0.1));
  const budget = timeoutMs - returnMargin;
  const deadline = performance.now() + budget;
  const fallbackReserve = fallbacks.length ? Math.min(3500, Math.floor(budget / 2), Math.max(600, Math.floor(budget / 4))) : 0;
  const errors = [];

  let plan = [primary, ...fallbacks];
  if (parallel && fallbacks.length) {
    const group = new AbortController();
    const contestants = plan.slice(0, 2);
    try {
      return await Promise.any(contestants.map((entry, index) =>
        requestBefore(deadline, options => translate(entry, options), external?AbortSignal.any([group.signal,external]):group.signal).then(result => ({
          ...result, provider: entry.id, viaParallel: true, ...(index === 1 ? { viaFallback: true } : {}),
        }))));
    } catch (error) {
      external?.throwIfAborted();
      for (const [index, failure] of error.errors.entries()) errors.push(`${contestants[index].id}: ${failure?.message || failure}`);
      plan = plan.slice(2);
    } finally {
      group.abort(Object.assign(new Error("parallel_winner"), { code: "parallel_winner" }));
    }
  }
  for (const entry of plan) {
    const isPrimary = entry === primary;
    const limit = isPrimary ? deadline - fallbackReserve : deadline;
    if (performance.now() >= deadline) break;
    try {
      const result = await requestBefore(limit, budgetOpts => translate(entry, budgetOpts), external);
      if (!isPrimary) onFallback(entry.id, errors[0]);
      return { ...result, provider: entry.id, ...(!isPrimary ? { viaFallback: true } : {}) };
    } catch (error) {
      external?.throwIfAborted();
      errors.push(`${entry.id}: ${error?.message || error}`);
    }
  }

  const expired = performance.now() >= deadline - 1 || errors.at(-1)?.endsWith(": provider_timeout");
  throw Object.assign(new Error(errors.join(" | ") || "provider_timeout"), { status: expired ? 504 : 502 });
}

module.exports = { createTranslationFlow, translateWithBudget };
