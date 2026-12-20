"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_HINTS = 6;
const MAX_HINT_CHARS = 180;
const HAN = /\p{Script=Han}/u;
const WORD = /[\p{L}\p{N}\p{M}_]/u;

function normalize(text) {
  return text.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'")
    .replace(/[‐‑–—]/g, "-").replace(/\s+/g, " ").trim();
}

function direction(target) {
  if (/^en(?:[-_]|$)/i.test(target)) return "en";
  if (/^zh(?:[-_](?:hans(?:[-_].+)?|cn|sg))?$/i.test(target)) return "zh";
  return null;
}

function buildIndex(entries) {
  const candidates = new Map();
  for (const entry of entries) {
    if (entry.status !== "official" && entry.status !== "community" && entry.status !== "custom") continue;
    for (const language of ["en", "zh"]) {
      if(language==="zh" && entry.category==="chat" && entry.status==="community")continue;
      const target = language === "en" ? "zh" : "en";
      for (const [i, name] of [entry[language], ...(entry.aliases?.[language] || [])].entries()) {
        if (!name || !entry[target]) continue;
        const key = normalize(name);
        if (!key) continue;
        const rank = (i === 0 ? 3 : 0) + (entry.status === "custom" ? 5 : entry.status === "official" ? 1 : 0);
        const id = target + "\0" + key;
        const previous = candidates.get(id);
        if (!previous || rank > previous.rank) {
          candidates.set(id, { key, name, rank, entry, target, conflict: false });
        } else if (rank === previous.rank && entry[target] !== previous.entry[target]) {
          previous.conflict = true;
        }
      }
    }
  }
  const roots = { en: new Map(), zh: new Map() };
  const conflicts = [];
  for (const candidate of candidates.values()) {
    const { key, target, conflict } = candidate;
    if (conflict) { conflicts.push(key); continue; }
    let children = roots[target];
    for (const char of key) {
      if (!children.has(char)) children.set(char, { children: new Map() });
      const node = children.get(char);
      children = node.children;
    }
    // The empty key is reserved for a complete name at this node.
    children.set("", candidate);
  }
  return { roots, conflicts };
}

function hasWordNeighbor(char) {
  return Boolean(char && WORD.test(char) && !HAN.test(char));
}

function lookup(index, original, targetLanguage, onCustom, onMatch) {
  const root = index.roots[direction(targetLanguage)];
  if (!root) return [];
  const text = Array.from(normalize(original));
  const seen = new Set();
  const hints = [];
  let chars = 0;
  const hits=[];
  for (let start = 0; start < text.length; start++) {
    let children = root;
    for (let end = start; end < text.length; end++) {
      const node = children.get(text[end]);
      if (!node) break;
      children = node.children;
      const match = children.get("");
      if (!match) continue;
      if (!HAN.test(text[start]) && hasWordNeighbor(text[start - 1])) continue;
      if (!HAN.test(text[end]) && hasWordNeighbor(text[end + 1])) continue;
      hits.push({match,start,end,size:end-start+1});
    }
  }
  // Resolve overlapping spans before emitting hints in chat order. For example,
  // "focus Fire Scarabs" must not consume the skill's first word as "focus fire".
  if(hits.length>1){
    hits.sort((a,b)=>b.size-a.size || b.match.rank-a.match.rank || a.start-b.start);
    const used=new Uint8Array(text.length);
    for(const hit of hits){
      hit.skip=used.subarray(hit.start,hit.end+1).includes(1);
      if(!hit.skip)used.fill(1,hit.start,hit.end+1);
    }
    hits.sort((a,b)=>a.start-b.start);
  }
  for(const hit of hits){
    if(hit.skip)continue;
    if(hints.length===MAX_HINTS)break;
    const { entry, name, target } = hit.match;
    const id = entry.en + "\0" + entry.zh;
    if (seen.has(id)) continue;
    const pair = [name, entry[target]];
    const length = pair[0].length + pair[1].length + 4;
    if (chars + length > MAX_HINT_CHARS) continue;
    seen.add(id);
    if (entry.status === "custom") onCustom?.(pair);
    onMatch?.(pair, entry);
    hints.push(pair);
    chars += length;
  }
  return hints;
}

function load(file = path.join(__dirname, "..", "config", "terminology.local.json")) {
  // A clean source checkout can run without Valve's local data. A generated file
  // is loaded once per bridge process and changes invalidate that process's cache.
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : '{"schemaVersion":1,"entries":[]}';
  const data = JSON.parse(raw);
  if (data.schemaVersion !== 1 || !Array.isArray(data.entries)) throw new Error("Unsupported terminology schema");
  const index = buildIndex(data.entries);
  const revision = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);
  return { revision, index, hints: (text, target, custom, match) => lookup(index, text, target, custom, match) };
}

// Chat abbreviations are incoming-only. For longer messages they are hints.
const lanes={green:"绿路",blue:"蓝路",yellow:"黄路",purple:"紫路",mid:"中路"};
function chatHints(text,hints,binding,roster) {
  function add(word,value) {
    const pair=[word,value];
    hints.unshift(pair);
    binding.unshift(pair);
  }
  if(roster.some(p=>binding.includes(p))){
    const verb=text.match(/\bfocus\b/i);
    if(verb&&!binding.some(p=>normalize(p[0])==="focus fire"))add(verb[0],"集火");
    const spree=text.match(/\b(?:going|went|goes) (?:nuts|crazy|insane)\b/i);
    if(spree)add(spree[0],"杀疯了");
  }
  const lane=/\b(push(?:in[g]?|ed)?|def(?:end(?:ing)?)?|hold|gank|rotate to|lose|lost|losing|save|clear)\s+(green|blue|yellow|purple|mid)\b(?=\s*(?:[.!?,]|$|now\b|pls\b|please\b|lane\b))/ig;
  for(const m of text.matchAll(lane)){
    if(binding.length>=MAX_HINTS)break;
    const verb=m[1].toLowerCase(),name=lanes[m[2].toLowerCase()];
    add(m[0],(/^(lose|lost|losing)$/.test(verb)?name+"丢了":
      (/^push/.test(verb)?"推":verb==="gank"?"抓":verb==="rotate to"?"转":verb==="clear"?"清":"守")+name));
  }
  if(/\b(?:mid|lane|teamfight)\b/i.test(text) && (roster.length || /\b(?:anc[h]?or|defend|rotate|gank|lane|hold)\b/i.test(text))){
    const role=text.match(/\banc[h]?or\b/i);
    if(role)add(role[0],"核心");
    if(/\bmid\b/i.test(text)&&!binding.some(([s])=>/\bmid\b/i.test(s)))add(text.match(/\bmid\b/i)[0],"中路");
  }
  const health=roster.length&&text.match(/\b(?:is |are )?low(?: hp)?\b(?!\s+\w)/i);
  if(health){
    if(!roster.some(hero=>binding.includes(hero)))return;
    add(health[0],"残血");
  }
}

// Ambiguous chat words are only binding in game context. OpenAI also receives
// the original contextual hints so it can distinguish e.g. a prison warden.
function gameTerms(index, text, target) {
  const custom = new Set(), entries = new Map();
  const hints = index.hints(text, target, p=>custom.add(p), (p,e)=>entries.set(p,e));
  const exact=normalize(text), zh=direction(target)==="zh";
  const bare=exact.replace(/^[\s!?,.:;，。！？@]+|[\s!?,.:;，。！？]+$/gu,"");
  const roster=hints.filter(p=>entries.get(p)?.category==="hero");
  // A name is binding for calls, combat, builds and player reactions. Keep
  // common nouns out of hard constraints even when a lane is mentioned nearby.
  const ordinary=/\b(?:prison warden|(?:my|your|his|her|the) (?:coat |pants? )?pocket|pocket (?:money|watch)|poison ivy|silver (?:coin|ring|medal)|seven (?:minutes?|seconds?|people|kills?|players?)|(?:a|the) (?:homeless )?drifter (?:on|in|from)|degrees? kelvin)\b/iu;
  const tactical=/\b(?:focus|kill(?:ed|s)?|gank|lane|ults?|ultimate|mid|buy|bought|enemy|all(y|ies)|build|stun|nerf|buff|cast|cooldown|teamfight|hp|dmg|defend|carr(?:y|ies|ied|ying)|fed|feeding|low|dead|respawn|go(?:es|ing)? (?:nuts|crazy|insane)|popping off|op|broken|diff|ez|gg|save[ds]?|heal|help|report|pick(?:ed)?|ban|main|farm\w*|roam\w*|jungle|rotat\w*|diving|no mana|insane|clutch|carried|carrying|unstoppable|mvp|overpowered|outplayed)\b|集火|先打|对面|没大|开团|装备|技能|冷却|队友|支援|发育|买|出装|大招|中路|团战|残血|击杀|杀疯|快撤|没血/iu.test(text);
  const game=tactical || (roster.length>0 && /\bpush\w*\b/i.test(text)) || /\b(?:push\w*|clear|rotate|hold|defend)\s+(?:the\s+)?(?:lane|wave|mid|base|walker|guardian)\b/i.test(text);
  const incoming=zh && /[a-z]/i.test(text);
  const named=new Set();
  const binding=hints.filter(pair=>{
    const e=entries.get(pair);
    if(!e)return false;
    const single=bare===normalize(pair[0]);
    if(!custom.has(pair)){
      if(e.category==="chat")return false;
      if(e.category==="item" && zh && normalize(pair[0])!==normalize(e.en) &&
         /^(active|remover|rounds|booster|cleanse|weaken|debuff)$/i.test(pair[0]) &&
         !/\b(?:buy|bought|item|build|equip)\b/i.test(text))return false;
      if(!single && zh && ["item","skill"].includes(e.category) && !pair[0].includes(" ") &&
         !/\b(?:buy|bought|use|using|cast|used|build|equip|item|skill|ability|cooldown|cd|upgrade|proc|need)\b/i.test(text) &&
         !roster.length)return false;
      if(e.category==="hero"){
        if(!single && zh && ordinary.test(exact) && [...exact.matchAll(new RegExp(ordinary.source,"igu"))]
          .some(m=>m[0].includes(normalize(pair[0]))))return false;
        if(!single && zh && !game && roster.length<2 &&
          !hints.some(p=>["skill","item","slang"].includes(entries.get(p)?.category)) &&
          !/^(?:damn|wow|nice|wtf|our|their|this|that|pls|please|hey)\s/.test(exact))return false;
        if(!single && !zh && !game && (pair[0]!==e.zh || /口袋|悖论|青藤|开尔文/.test(pair[0])))return false;
      }else if(!single && !game && !(["item","skill","mechanic","neutral"].includes(e.category)&&pair[0].includes(" ")))return false;
    }
    if(custom.has(pair)||["hero","item","skill"].includes(e.category)||
       (zh && game && e.id==="community:creep"))named.add(pair);
    return true;
  });
  const hero=roster[0], single=binding.find(pair=>bare===normalize(pair[0]));
  const short=hints.find(p=>entries.get(p)?.status==="community" && entries.get(p)?.category==="chat"&&normalize(p[0])===bare);
  let call=null;
  if(incoming && single && (named.has(single)||entries.get(single)?.status==="official"))call=single[1]+(text.trim().match(/[!?,.，。！？]+$/u)?.[0]||"");
  else if(incoming && !custom.size){
    if(short)call=short[1];
    else if(["mid","ult","cd"].includes(bare))call=({mid:"中路",ult:"大招",cd:"冷却"})[bare];
    else if(hero && exact==="focus "+normalize(hero[0]))call="集火"+hero[1];
    if(!call)chatHints(text,hints,binding,roster);
  }
  return {hints,custom,binding,named:[...named],tactical:incoming&&(binding.length||call||tactical),call};
}

// Compare whole names. Restore untranslated names only, never guess the meaning
// of a different translated word. Invalid results cannot win a race or be cached.
function guarded(result, pairs) {
  if(!pairs?.length)return result;
  let text=result.translation;
  const present=word=>HAN.test(word)?text.includes(word):substitute(text,[[word,"\0"]])!==text;
  for(const [source,target] of pairs){
    if(present(target))continue;
    if(present(source))text=substitute(text,[[source,target]]);
    else throw Error("missing_game_term");
  }
  return {...result,translation:text};
}

// Providers without a glossary API receive only validated, whole term substitutions.
function substitute(text, pairs) {
  if(!pairs.length)return text;
  const map=new Map(pairs.map(([a,b])=>[normalize(a),b]));
  const alternatives=[...map.keys()].sort((a,b)=>b.length-a.length)
    .map(x=>x.replace(/[.*+?^$()|[\]\\]/g,"\\$&").replace(/ /g,"\\s+"));
  return text.replace(new RegExp(alternatives.join("|"),"giu"),(word,i)=>{
    if(!HAN.test(word[0])&&hasWordNeighbor(text[i-1]))return word;
    if(!HAN.test(word.at(-1))&&hasWordNeighbor(text[i+word.length]))return word;
    return map.get(normalize(word))??word;
  });
}

module.exports = { guarded, gameTerms, substitute, buildIndex, lookup, load, direction, normalize, MAX_HINTS, MAX_HINT_CHARS };
