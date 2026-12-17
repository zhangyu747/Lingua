"use strict";
const fs = require("node:fs");
const path = require("node:path");

function chatLayout(file) {
  const fd = fs.openSync(file, "r");
  try {
    const header = Buffer.alloc(12);
    if (fs.readSync(fd, header) !== 12 || header.readUInt32LE(0) !== 0x55aa1234) return false;
    const version = header.readUInt32LE(4), size = header.readUInt32LE(8);
    if (![1, 2].includes(version) || !size || size > 8*1024*1024) return null;
    const tree = Buffer.alloc(size);
    if (fs.readSync(fd, tree, 0, size, version === 1 ? 12 : 28) !== size) return null;
    let pos = 0;
    function field() {
      const end = tree.indexOf(0, pos);
      if (end < 0) throw Error("Incomplete VPK tree");
      const value = tree.toString("utf8", pos, end).toLowerCase();
      pos = end + 1;
      return value;
    }
    for (let ext; (ext = field());) for (let dir; (dir = field());) for (let name; (name = field());) {
      if (pos + 18 > size || tree.readUInt16LE(pos+16) !== 65535) return null;
      if (ext === "vxml_c" && dir.replaceAll("\\", "/") === "panorama/layout" &&
          (name === "chat" || name === "hudchat")) return true;
      pos += 18 + tree.readUInt16LE(pos+4);
    }
    return false;
  } catch { return null; }
  finally { fs.closeSync(fd); }
}

function freeSlot(directory, entries) {
  const occupied = new Set();
  for (const name of entries) {
    const match = /^(?:\d+_)?pak(\d+)_(?:dir|\d+)\.vpk$/i.exec(name);
    if (match) occupied.add(Number(match[1]));
  }
  for (let n=1; n<=99; n++) {
    if (!occupied.has(n)) return path.join(directory, "pak" + String(n).padStart(2,"0") + "_dir.vpk");
  }
  return null;
}

module.exports = { chatLayout, freeSlot };
