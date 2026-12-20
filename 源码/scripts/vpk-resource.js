"use strict";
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

module.exports = { resource };
