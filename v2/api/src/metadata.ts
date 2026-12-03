/**
 * Removes hidden metadata from uploaded photos before they are stored or sent to the vision model. Only the
 * parts needed to draw the picture are kept (an allowlist), so EXIF/GPS, XMP, IPTC, comments, thumbnails,
 * unknown blocks and data appended after the image all go. The picture data is copied byte for byte.
 * A JPEG keeps only its rotation, so it is not shown sideways.
 */
export function stripMetadata(bytes: Buffer, mime: "image/jpeg" | "image/png" | string): Buffer {
  if (mime === "image/jpeg") return stripJpeg(bytes);
  if (mime === "image/png") return stripPng(bytes);
  throw new Error("unsupported image type");
}

const APP0 = 0xe0; // JFIF
const APP1 = 0xe1; // EXIF (read for orientation only)
const APP2 = 0xe2; // ICC colour profile
const APP14 = 0xee; // Adobe colour transform
const SOS = 0xda;
const EOI = 0xd9;
const EXIF = Buffer.from("Exif\0\0", "latin1");

/**
 * Allowlist: tables and frame headers needed to decode (DQT, DHT, SOFn, DRI, DAC), the scans themselves,
 * a JFIF header without its thumbnail, an ICC profile and the Adobe colour marker. Everything else,
 * including unknown APPn blocks, comments and anything after the end marker, is dropped.
 */
function keepJpegSegment(marker: number, segment: Buffer): Buffer | null {
  if (marker === 0xdb || marker === 0xc4 || marker === 0xdd || marker === 0xcc) return segment;
  if (marker >= 0xc0 && marker <= 0xcf) return segment; // SOF0..SOF15 (C4 DHT and CC DAC handled above)
  if (marker === APP0 && segment.subarray(4, 9).toString("latin1") === "JFIF\0" && segment.length >= 18) {
    const jfif = Buffer.from(segment.subarray(0, 18)); // header only; thumbnail width/height set to 0
    jfif.writeUInt16BE(16, 2);
    jfif[16] = 0;
    jfif[17] = 0;
    return jfif;
  }
  if (marker === APP2 && segment.subarray(4, 16).toString("latin1") === "ICC_PROFILE\0") return segment;
  if (marker === APP14 && segment.subarray(4, 9).toString("latin1") === "Adobe") return segment;
  return null;
}

/** End of an entropy-coded scan: the next marker that is not a stuffed 0xFF00 or a restart marker. */
function scanEnd(b: Buffer, from: number): number {
  for (let i = from; i + 1 < b.length; i++) {
    if (b[i] !== 0xff) continue;
    const next = b[i + 1];
    if (next === 0x00 || next === 0xff || (next >= 0xd0 && next <= 0xd7)) continue;
    return i;
  }
  return b.length;
}

function stripJpeg(b: Buffer): Buffer {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) throw new Error("not a JPEG");
  const kept: Buffer[] = [];
  let orientation = 1;
  let afterApp0 = 0; // where a minimal EXIF goes: after JFIF if there is one
  let i = 2;
  let sawScan = false;
  for (;;) {
    if (i >= b.length) {
      if (!sawScan) throw new Error("broken JPEG");
      break; // truncated after a scan: close it below
    }
    if (i + 2 > b.length || b[i] !== 0xff) throw new Error("broken JPEG");
    while (b[i + 1] === 0xff) i++; // fill bytes
    const marker = b[i + 1];
    if (marker === EOI) break; // anything after the end marker is dropped
    if (i + 4 > b.length) throw new Error("broken JPEG");
    const length = b.readUInt16BE(i + 2);
    if (length < 2 || i + 2 + length > b.length) throw new Error("broken JPEG");
    const segment = b.subarray(i, i + 2 + length);
    if (marker === SOS) {
      const end = scanEnd(b, i + 2 + length);
      kept.push(b.subarray(i, end)); // scan header and its image data, unchanged
      sawScan = true;
      i = end;
      continue;
    }
    if (marker === APP1 && segment.subarray(4, 10).equals(EXIF)) orientation = readOrientation(segment.subarray(10)) ?? orientation;
    const keep = keepJpegSegment(marker, segment);
    if (keep) {
      kept.push(keep);
      if (marker === APP0 && kept.length === 1) afterApp0 = 1;
    }
    i += 2 + length;
  }
  if (!sawScan) throw new Error("broken JPEG");
  if (orientation !== 1) kept.splice(afterApp0, 0, orientationExif(orientation));
  return Buffer.concat([b.subarray(0, 2), ...kept, Buffer.from([0xff, EOI])]);
}

/** Orientation (tag 0x0112) from a TIFF block, or null when it cannot be read. */
function readOrientation(t: Buffer): number | null {
  if (t.length < 8) return null;
  const order = t.toString("latin1", 0, 2);
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  const u16 = (o: number) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o: number) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));
  const ifd = u32(4);
  if (ifd + 2 > t.length) return null;
  const count = u16(ifd);
  for (let n = 0; n < count; n++) {
    const e = ifd + 2 + n * 12;
    if (e + 12 > t.length) return null;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** A minimal APP1 holding only the orientation. */
function orientationExif(orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(42, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8); // one entry
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12); // SHORT
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(orientation, 18);
  tiff.writeUInt32BE(0, 22); // no next IFD
  const data = Buffer.concat([EXIF, tiff]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xff00 | APP1, 0);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Allowlist: chunks needed to draw the picture correctly; text, eXIf, time and unknown/private chunks are dropped.
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "pHYs"]);

function stripPng(b: Buffer): Buffer {
  if (b.length < 8 || !b.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error("not a PNG");
  const kept: Buffer[] = [PNG_SIGNATURE];
  let i = 8;
  let ended = false;
  while (i < b.length) {
    if (i + 12 > b.length) throw new Error("broken PNG");
    const length = b.readUInt32BE(i);
    const end = i + 12 + length;
    if (end > b.length) throw new Error("broken PNG");
    const type = b.toString("latin1", i + 4, i + 8);
    if (PNG_KEEP.has(type)) kept.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") {
      ended = true;
      break;
    }
  }
  if (!ended) throw new Error("broken PNG");
  return Buffer.concat(kept);
}
