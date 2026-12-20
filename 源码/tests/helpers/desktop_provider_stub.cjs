"use strict";

const { EventEmitter } = require("node:events");
const https = require("node:https");
const original = https.request;

https.request = function (url, options, callback) {
  const engine = new URL(url).hostname;
  if (engine !== "api.deepseek.com" && engine !== "edge.microsoft.com") return original.call(this, url, options, callback);
  const req = new EventEmitter();
  let body = "";
  let timer;
  let settled = false;
  const signal = options.signal;
  const cancel = () => req.destroy(signal.reason);
  req.setTimeout = () => req;
  req.write = chunk => { body += chunk; };
  req.destroy = error => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    queueMicrotask(() => req.emit("error", error));
  };
  req.end = () => {
    const deepseek = engine === "api.deepseek.com";
    const content = JSON.parse(body);
    const text = deepseek ? content.messages[1].content : content[0];
    const slow = /PARALLEL_SLOW/.test(text);
    const fallback = /SEQUENTIAL_FALLBACK/.test(text);
    const response = deepseek ? { model: "deepseek-flash", choices: [{ message: { content: "模拟 DeepSeek 译文" } }],
      usage: { prompt_tokens: 18, completion_tokens: 5, total_tokens: 23, prompt_cache_hit_tokens: 6 } }
      : [{ translations: [{ text: "模拟 Bing 译文" }] }];
    const value = String(text);
    let reply;
    if (/BOUND_/.test(value)) reply = "w".repeat(Number(value.match(/BOUND_(\d+)/)[1]));
    if (value.includes("RACE_OVERSIZE") && !deepseek) reply = "x".repeat(401);
    if (value.includes("MULTILINE")) reply = "Mina\nwait 12s 😀";
    if (value.includes("COMMAND_TEST")) reply = "/quit";
    if (value.includes("SEMANTIC_TEST")) {
      if (deepseek && !content.messages[0].content.includes("Fit 400 UTF-16")) throw Error("missing compact instructions");
      reply = "Don't fight Mina mid. Wait 12s for ult, then defend left.";
    }
    if (value.includes("CUT_TEST") && deepseek) response.choices[0].finish_reason = "length";
    if (reply && deepseek) response.choices[0].message.content = reply;
    if (reply && !deepseek) response[0].translations[0].text = reply;
    if (signal?.aborted) { cancel(); return; }
    signal?.addEventListener("abort", cancel, { once: true });
    timer = setTimeout(() => {
      settled = true;
      signal?.removeEventListener("abort", cancel);
      const res = new EventEmitter();
      res.statusCode = value.includes("FAIL_BOTH") ? 500 : deepseek && fallback ? 429 : 200;
      res.headers = {};
      callback(res);
      res.emit("data", JSON.stringify(res.statusCode === 429 ? { error: { message: "test limit" } } : response));
      res.emit("end");
    }, deepseek ? (slow ? 350 : 65) : 18);
  };
  return req;
};
