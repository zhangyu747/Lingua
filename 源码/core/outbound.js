"use strict";
// Compatibility envelope inherited from Panorama, not a Valve server limit.
// The VPK build embeds this same value at the final submission boundary.
const policy = Object.freeze({ strategy: "natural-compact-v1", units: "utf16", limit: 400,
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
  return { mode, budget, aim, known: capacity < policy.limit, compact, refit, pair, strategy: policy.strategy };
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
module.exports = { teamParts, envelope, policy, plan, validate, instruction };
