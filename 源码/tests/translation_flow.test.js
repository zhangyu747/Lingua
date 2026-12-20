"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { performance } = require("node:perf_hooks");
const { setTimeout: sleep } = require("node:timers/promises");
const { createTranslationFlow, translateWithBudget } = require("../core/translation_flow");

const mainResult = { translation: "primary" };
const fallbackResult = { translation: "fallback", viaFallback: true };
const primary = { id: "openai" };
const bing = { id: "bing" };
const ignoreLog = () => {};

test("fallback results expire after 30 seconds and primary results after 30 minutes", async () => {
  let now = 100;
  const flow = createTranslationFlow(() => now);
  await flow.share("old", 100, () => fallbackResult);
  await flow.share("main", 100, () => mainResult);
  now = 30_099;
  assert.equal(flow.cached("old"), fallbackResult);
  now++;
  assert.equal(flow.cached("old"), null);
  assert.equal(flow.cached("main"), mainResult);
  await flow.share("old", 100, () => mainResult);
  assert.equal(flow.cached("old"), mainResult);
  now = 1_800_100;
  assert.equal(flow.cached("main"), null);
});

test("identical concurrent work shares one operation and failures are retryable", async () => {
  const flow = createTranslationFlow();
  let calls = 0;
  const operation = async () => { calls++; return mainResult; };
  const batch = Array.from({ length: 12 }, () => flow.share("same", 200, operation));
  assert.ok(batch.every(item => item === batch[0]));
  await Promise.all(batch);
  assert.equal(calls, 1);

  const fail = () => { throw new Error("temporary"); };
  await assert.rejects(flow.share("retry", 200, fail), /temporary/);
  assert.equal(flow.cached("retry"), null);
  assert.equal(await flow.share("retry", 200, operation), mainResult);
});

test("different request timeouts do not share an in-flight deadline or let fallback overwrite primary", async () => {
  const flow = createTranslationFlow();
  const one = flow.share("same", 200, () => mainResult);
  let resolveFallback;
  const two = flow.share("same", 400, () => new Promise(resolve => { resolveFallback = resolve; }));
  assert.notEqual(one, two);
  await one;
  resolveFallback(fallbackResult);
  await two;
  assert.equal(flow.cached("same"), mainResult);
});

test("slow primary is canceled early so fallback can finish within the shared deadline", async () => {
  const started = performance.now();
  const calls = [];
  let mainSignal;
  const result = await translateWithBudget(440, primary, [bing], async ({ id }, { signal, timeoutMs }) => {
    calls.push([id, timeoutMs]);
    if (id === "openai") {
      mainSignal = signal;
      return sleep(1000, mainResult, { signal });
    }
    return sleep(20, { translation: "Bing translated" }, { signal });
  }, ignoreLog);
  assert.equal(mainSignal.aborted, true);
  assert.deepEqual(result, { translation: "Bing translated", provider: "bing", viaFallback: true });
  assert.deepEqual(calls.map(call => call[0]), ["openai", "bing"]);
  assert.ok(calls[0][1] < 250 && calls[1][1] < 250);
  assert.ok(performance.now() - started < 550);
});

test("a primary and fallback that never finish have one overall timeout", async () => {
  const start = performance.now();
  const signals = [];
  await assert.rejects(translateWithBudget(350, primary, [bing], (_, { signal }) => {
    signals.push(signal);
    return new Promise(() => {});
  }, ignoreLog), (error) => error.status === 504);
  assert.ok(performance.now() - start < 520);
  assert.equal(signals.length, 2);
  assert.ok(signals.every(signal => signal.aborted));
});
