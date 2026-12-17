"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { crc32 } = require("node:zlib");

const STOCK_SHA256 = "688a12f49c76b6284a79e3ed7a655c6fca6a12cb3d3214918ba2eeedfb17b1c6";
const SCRIPT = "panorama/scripts/lingua_chat.vjs_c";
const substitutions = [
  {
    scope: "  function enqueueOutgoing(text, done) {",
    from: "    // 翻译前占位替换:",
    to: "    // 队列等待死线",
    code: '    // Send the original sentence so the bridge can determine game meaning in context.\n' +
      '    State.queue.push({ kind: "outgoing", row: null, sig: null, record: { text }, attempts: 0, done: once, enqueuedAt: nowMs(), originalText: text });\n',
  },
  {
    scope: "    const skipTranslation = shouldSkip(record);",
    from: "    // 混合消息(",
    to: "    const sig = makeSignature(record);",
    code: "    // Translate mixed-language messages in full, preserving the sentence context.\n" +
      "    const mixedFrag = null;\n",
  },
];

function ranges(text) {
  return substitutions.map(({ scope, from, to, code }) => {
    const at = text.indexOf(scope);
    const start = text.indexOf(from, at + scope.length);
    const end = text.indexOf(to, start + from.length);
    if (at < 0 || text.indexOf(scope, at + scope.length) !== -1 || start < at || end <= start || end - start > 2500) {
      throw new Error(`Cannot identify the released Panorama block: ${scope}`);
    }
    return { start, end, code };
  });
}

function patchSource(text) {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  for (const { start, end, code } of ranges(text).reverse()) {
    text = text.slice(0, start) + code.replaceAll("\n", newline) + text.slice(end);
  }
  return text;
}

function resource(bytes, name) {
  const treeEnd = 28 + bytes.readUInt32LE(8);
  let i = 28;
  const field = () => {
    const next = bytes.indexOf(0, i);
    if (next < 0 || next >= treeEnd) throw new Error("Invalid VPK tree field");
    const value = bytes.toString("utf8", i, next);
    i = next + 1;
    return value;
  };
  for (let ext; (ext = field());) for (let dir; (dir = field());) for (let stem; (stem = field());) {
    const crcOffset = i;
    const preload = bytes.readUInt16LE(i + 4);
    const archive = bytes.readUInt16LE(i + 6);
    const offset = treeEnd + bytes.readUInt32LE(i + 8);
    const length = bytes.readUInt32LE(i + 12);
    if (bytes.readUInt16LE(i + 16) !== 0xffff) throw new Error("Invalid VPK entry");
    i += 18 + preload;
    if (`${dir}/${stem}.${ext}` === name) {
      if (archive !== 0x7fff || preload || offset + length > bytes.length) throw new Error("Expected an inline compiled script");
      return { crcOffset, bytes: bytes.subarray(offset, offset + length) };
    }
  }
  throw new Error(`Missing resource: ${name}`);
}

function patchVpk(input) {
  if (createHash("sha256").update(input).digest("hex") !== STOCK_SHA256) {
    throw new Error("Expected the exact original v1.2.5 VPK. For other builds use the upstream compiler.");
  }
  const pack = Buffer.from(input);
  const script = resource(pack, SCRIPT);
  // Read only the UTF-8 Panorama source tail. The preceding binary resource
  // metadata must remain byte-identical, including its block offsets and sizes.
  const start = script.bytes.indexOf(Buffer.from("// Babel"));
  if (start < 0) throw new Error("Missing Panorama source marker");
  const source = script.bytes.subarray(start);
  const decoded = new TextDecoder("utf-8", { fatal: true }).decode(source);
  for (const section of ranges(decoded)) {
    const startByte = Buffer.byteLength(decoded.slice(0, section.start));
    const size = Buffer.byteLength(decoded.slice(section.start, section.end));
    const patch = Buffer.from(section.code);
    if (patch.length > size) throw new Error("Cannot preserve Panorama resource size");
    source.fill(0x20, startByte, startByte + size);
    patch.copy(source, startByte);
    source[startByte + size - 1] = 0x0a;
  }
  pack.writeUInt32LE(crc32(script.bytes), script.crcOffset);
  const treeEnd = 28 + pack.readUInt32LE(8);
  const hashes = treeEnd + pack.readUInt32LE(12);
  createHash("md5").update(pack.subarray(28, treeEnd)).digest().copy(pack, hashes);
  createHash("md5").update(pack.subarray(0, hashes + 32)).digest().copy(pack, hashes + 32);
  return pack;
}

if (require.main === module) {
  const [stock, output] = process.argv.slice(2);
  if (!stock || !output) throw new Error(`Usage: node ${path.basename(__filename)} <original v1.2.5 VPK> <new VPK>`);
  fs.writeFileSync(output, patchVpk(fs.readFileSync(stock)), { flag: "wx" });
}

module.exports = { patchVpk, patchSource, resource };
