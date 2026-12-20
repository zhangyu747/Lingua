"use strict";

const fs = require("node:fs");
const { EventEmitter } = require("node:events");
const https = require("node:https");

const translations = new Map([
  ["大招","Ultimate"], ["我的大招快好了","My ultimate is almost ready."],
  ["别交大招，等12秒。","Don't use your ultimate. Wait 12 seconds."],
  ["等大招冷却好了再打中立 Boss","Wait until my ultimate is off cooldown, then hit the neutral boss."],
  ["Focus Warden.", "集火沃督。"], ["My dad is a prison warden.", "我爸是监狱长。"],
  ["I'm farming.", "我在发育。"], ["I work in farming.", "我从事农业。"],
  ["Push the lane.", "推线。"], ["Push the button.", "按按钮。"],
  ["Don't feed.", "别送人头。"], ["Feed the cat.", "喂猫。"],
  ["Focus Mina, she has ult.", "集火米娜，她有大。"],
  ["我在中区头目那边用传送石。", "I'll use Warp Stone by the Mid-Boss."],
  ["Good morning.", "早上好。"],
  ["Warden bought Warp Stone.", "沃督买了传送石。"],
]);

https.request = function (url, opts, onResponse) {
  const host = new URL(url).hostname;
  let body = "";
  const req = new EventEmitter();
  req.setTimeout = () => req;
  req.destroy = (error) => { if (error) req.emit("error", error); };
  req.write = (chunk) => { body += chunk; };
  req.end = (chunk) => {
    if (chunk) body += chunk;
    process.nextTick(() => {
      const response = new EventEmitter();
      response.headers = {};
      let result;
      if (host === "api.deepseek.com" && opts.method === "POST") {
        const data = JSON.parse(body);
        const message = data.messages[1].content.split("\n").slice(1).join("\n");
        if (process.env.TERMINOLOGY_TEST_REQUESTS) {
          fs.appendFileSync(process.env.TERMINOLOGY_TEST_REQUESTS, JSON.stringify({ host, data, message }) + "\n");
        }
        response.statusCode = message === "Warden bought Warp Stone." ? 429 : 200;
        result = response.statusCode === 200
          ? { choices: [{ message: { content: translations.get(message) || "mock translation" } }] }
          : { error: { message: "mock rate limit" } };
      } else if (host === "edge.microsoft.com" && opts.method === "POST") {
        const data = JSON.parse(body);
        if (process.env.TERMINOLOGY_TEST_REQUESTS) {
          fs.appendFileSync(process.env.TERMINOLOGY_TEST_REQUESTS, JSON.stringify({ host, data }) + "\n");
        }
        response.statusCode = 200;
        result = [{ translations: [{ text: data[0]==="沃督 bought 传送石." ? "沃督买了传送石。" : translations.get(data[0]) || "mock translation" }] }];
      } else {
        response.statusCode = 404;
        result = {};
      }
      onResponse(response);
      response.emit("data", JSON.stringify(result));
      response.emit("end");
    });
  };
  return req;
};
