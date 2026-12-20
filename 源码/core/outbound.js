"use strict";
// Compatibility envelope inherited from Panorama, not a Valve server limit.
// The VPK build embeds this same value at the final submission boundary.
const policy = Object.freeze({ strategy: "team-chat-v2", units: "utf16", limit: 400,
  confirmedServerLimit: null, split: false, retry: false });
// Only accept the optional capacity on an existing outgoing envelope.
// The old transport parser remains strict for unrelated and inbound messages.
function envelope(raw, parse) {
  const header = /^(t=[A-Za-z0-9-]{1,16};out=[bt]):([1-9]\d{0,2}[rd]?)(;tm=\d{1,7}\n)/.exec(raw);
  if (!header) return parse(raw);
  const result = parse(header[1] + header[3] + raw.slice(header[0].length));
  if (result.outgoing) result.outgoing += ":" + header[2];
  return result;
}
function plan(text, target, value) {
  const match = /^(translation|bilingual)(?::([1-9]\d{0,2})([rd])?)?$/.exec(value || "");
  if (!match) return null;
  const mode = match[1], refit = Boolean(match[3]);
  const reserve = mode === "bilingual" ? text.length + 3 : 0;
  const capacity = Math.min(Number(match[2]) || policy.limit, policy.limit);
  const han = text.match(/\p{Script=Han}/gu)?.length || 0;
  const pair = match[3] === "d" && mode === "translation" && /^en(?:-|$)/i.test(target) && han > 0 && capacity < policy.limit;
  const budget = pair ? Math.min(policy.limit, 2 * capacity + 1) : (refit ? capacity : policy.limit) - reserve;
  // §13 of ipc-checklist-6726 noted two 72-character reads. This is a soft
  // prompt target only when no usable live TextEntry capacity was supplied.
  const aim = Math.max(1, capacity < policy.limit ? capacity - reserve : Math.min(72, budget));
  const compact = /^en(?:-|$)/i.test(target) && han > 0 &&
    (refit || text.length + 4 * han >= Math.min(120, aim * 0.85));
  return { gameEnglish: /^en(?:-|$)/i.test(target) && han > 0, mode, budget, aim, known: capacity < policy.limit, compact, refit, pair, strategy: policy.strategy };
}
// Also embedded in Panorama by build_outbound.js. Only split at whitespace.
function teamParts(text, max) {
  if (text.length <= max || text.length > 2 * max + 1) return null;
  let best = null, score = -Infinity;
  for (let i = 1; i <= max; i++) {
    if (!/\s/.test(text.charAt(i))) continue;
    const a = text.slice(0, i).trim(), b = text.slice(i).trim();
    if (!a || !b || b.length > max || /^[\/\\!]/.test(b)) continue;
    const rank = (/[.?!]$/.test(a) ? 4 : /[,;:]$/.test(a) ? 2 : 0)
      - Math.abs(a.length - b.length) / max - (/\b(?:not|don't|never|no|wait|until|if|after|before|in|at|the|\d+)$/i.test(a) ? 2 : 0);
    if (rank > score) { best = [a,b]; score = rank; }
  }
  return best;
}

// Short team calls are independent of the length-based retry/split policy.
const calls = new Map([
  ["大招","ult"], ["冷却","cd"], ["冷却时间","cd"], ["中区头目","midboss"],
  ["中立boss","midboss"], ["没大","no ult"], ["有大","ult up"], ["我有大","ult up"], ["我没大","no ult"], ["大招好了吗","ult up?"],
  ["开大","use ult"], ["别开大","don't ult"], ["别交大","save ult"],
  ["等我大招","wait for my ult"], ["等我大","wait for my ult"],
  ["撤退","back"], ["集合","group"], ["别开团","don't engage"],
  ["推左路","push left"], ["推右路","push right"], ["推中路","push mid"]
]);
function quickCall(text) {
  const key = text.normalize("NFKC").trim().toLowerCase().replace(/中立\s+boss/g,"中立boss");
  const question = key.endsWith("?") ? "?" : "";
  const phrase = key.replace(/[。.!?]+$/, "").trim();
  let call = calls.get(phrase);
  if (!call) {
    const status = /^(?:我的?)?大招(快好了|马上好了|快好|马上好|好了|还没好|没好|冷却中|还有?\s*\d+\s*秒(?:就好|就好了)?)$/.exec(phrase);
    if (!status) return null;
    const seconds = status[1].match(/\d+/);
    call = seconds ? "ult in " + seconds[0] + "s" :
      /快|马上/.test(status[1]) ? "ult almost up" :
      status[1] === "好了" ? "ult up" : "ult down";
  }
  return call.endsWith("?") ? call : call + question;
}

// Restrict direct sends to familiar English calls, never arbitrary Latin-script languages.
function preserveEnglish(text,target,plan) {
  if(!plan || !/^en(?:-|$)/i.test(target))return null;
  const short=/^(?:ggwp|gg|wp|nt|afk|mb|glhf|frfr|fr|ngl|tbh|idk|imo|lmao|wtf|rn|gl|ult|cd|ff|tp|adc|brb|hf|ty|thx|np|gj|ez|lol|omw|mid|push|top|bot|left|right|back|go|def|help|base|rush|now|pls|please|wait|nice|team|sorry|thanks|good|game|well|played|win|end|fast|lane|stop|yes|no)$/i;
  if(/^[a-z][a-z0-9 !?.,'_-]*$/i.test(text) && text.split(/[^a-z]+/i).filter(Boolean).every(x=>short.test(x)))return {direct:text};
  if(!plan.gameEnglish)return null;
  const prefix=text.match(/^(?:(?:ggwp|gg|wp|nt|afk|mb|glhf|frfr|fr|ngl|tbh|idk|imo|lmao|wtf|rn|gl|ult|cd|ff|tp|adc|brb|ty|np|gj|omw)(?![a-z0-9_])[\s,，.!！]*)+/i)?.[0]||"";
  const suffix=text.match(/(?<![a-z0-9_])(?:[\s,，]*(?:ggwp|gg|wp|nt|afk|mb|glhf|frfr|fr|ngl|tbh|idk|imo|lmao|wtf|rn|gl|ult|cd|ff|tp|adc|brb|ty|np|gj|omw)[.!！]*)+$/i)?.[0]||"";
  return prefix||suffix?{prefix,suffix,body:text.slice(prefix.length,text.length-suffix.length)}:null;
}

function gameStyle(text, hints, custom) {
  // Never override a custom phrase or a deliberately chosen term.
  const usesUlt = /大招|开大(?![门窗车灯])|有大(?:[了吗没，。！？]|$)|没大(?:[了招，。！？]|$)/.test(text);
  const usesCd = /冷却/.test(text);
  const usesBoss = /中区头目|中立\s*boss/i.test(text);
  const terms = hints.map(pair => {
    if (custom.has(pair)) return pair;
    const [from,to] = pair;
    if (usesUlt && to.toLowerCase() === "ultimate") return [from, from === "开大" ? "use ult" : from === "有大" ? "ult up" : "ult"];
    if (usesCd && to.toLowerCase() === "cooldown") return [from, "cd"];
    return pair;
  });
  const protectedTerm = word => [...custom].some(([from,to])=>word.test(from) || word.test(to));
  const ult = usesUlt && !protectedTerm(/大招|开大|有大|没大|\bult(?:imate)?s?\b/i);
  const cd = usesCd && !protectedTerm(/冷却|\bcooldown\b/i);
  const boss = usesBoss && !protectedTerm(/中区头目|中立\s*boss|mid.?boss/i);
  const prompt = " Use short team comms, no filler. Keep all calls, negations, names, numbers and conditions." +
    (ult ? " 大招 = ult. Say ult, never ultimate." : "") +
    (cd ? " 冷却 = cd. Ready = up." : "") + (boss ? " 中立Boss = midboss." : "");
  function shorten(value) {
    let s = String(value ?? "");
    if (ult) s = s.replace(/\b(?:ultimate|ult) abilities\b/gi,"ults")
      .replace(/\b(?:ultimate|ult) (?:ability|skill)\b/gi,"ult")
      .replace(/\bultimates\b/gi,"ults").replace(/\bultimate\b(?! (?:burst|goal|edition|frisbee)\b)/gi,"ult")
      .replace(/\bult is (?:off (?:cooldown|cd)|ready)\b/gi,"ult's up")
      .replace(/\bult (?:is )?(almost |nearly )?ready\b/gi,(_,soon)=>soon?"ult almost up":"ult up")
      .replace(/\bult (?:is )?off (?:cooldown|cd)\b/gi,"ult up");
    if (cd) s = s.replace(/\bcooldowns?\b/gi,w=>/s$/i.test(w)?"cds":"cd");
    if (boss) s = s.replace(/\b(?:neutral|mid)[ -]boss\b/gi,"midboss");
    if (/秒/.test(text) && !custom.size) s = s.replace(/(\d+) (?:seconds?|secs?)\b/gi,"$1s");
    if (!custom.size && /开团|打团/.test(text)) {
      s = s.replace(/\bdon['’]t (?:start (?:the |a )?fight|initiate (?:the |a )?fight)\b/gi,"don't engage");
    }
    if (!custom.size && /兵线|推线/.test(text)) {
      s = s.replace(/\bpush the (left|right|mid) (?:minion )?wave\b/gi,"push $1")
        .replace(/\bwait for me to push\b/gi,"wait till I push");
    }
    return s;
  }
  return { terms, prompt, shorten, direct: custom.size ? null : quickCall(text) };
}

function validate(result, plan) {
  if (!plan) return result;
  const translation = String(result.translation ?? "").replace(/[\r\n\u2028\u2029]+/gu, " ").trim();
  if (!translation || /^[\/\\]/u.test(translation) || /[\x00-\x1f\x7f]|\p{Cs}/u.test(translation))
    throw Error("unsafe_output");
  if (translation.length > plan.budget || (plan.pair && translation.length > plan.aim && !teamParts(translation, plan.aim)))
    throw Object.assign(Error("outbound_overflow"), { size: translation.length });
  return { ...result, translation };
}
function instruction(plan) {
  if (!plan?.compact) return "";
  if (plan.pair) return "\nCompress into one game call if possible, otherwise two short sentences separated by a space. Each at most " + plan.aim + " characters, aim for " + Math.floor(plan.aim * 0.84) + " each. No numbering. Keep negation, heroes, items, timing, numbers, lanes, conditions and order. Use common abbreviations.";
  if (plan.known && !plan.refit) return "\nFit " + plan.aim + " characters. Use terse game calls. Preserve negation, heroes, items, numbers, timing, lanes, conditions and order. No unfinished text.";
  const goal = plan.refit
    ? "Rewrite much more tightly. Aim below " + Math.floor(plan.aim * 0.88) + " characters."
    : "Aim for " + plan.aim + " characters or fewer.";
  return "\nFit " + plan.budget + " UTF-16 units maximum. " + goal +
    " Use concise game calls and common abbreviations. Keep negation, heroes, items, numbers, timing, lanes, conditions and order. No unfinished text.";
}
module.exports = { preserveEnglish, gameStyle, teamParts, envelope, policy, plan, validate, instruction };
