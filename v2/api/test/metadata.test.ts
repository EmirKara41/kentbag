import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { stripMetadata } from "../src/metadata.ts";
import { startTestApi, type Headers, type TestApi } from "./harness.ts";

// --- tiny image builders -------------------------------------------------------------------------
const seg = (marker: number, data: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xff00 | marker, 0);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};

/** An EXIF block (little endian) with Orientation in IFD0 and a GPS IFD holding a latitude. */
function exif(orientation: number) {
  const t = Buffer.alloc(64);
  t.write("II", 0, "latin1");
  t.writeUInt16LE(42, 2);
  t.writeUInt32LE(8, 4); // IFD0 at 8
  t.writeUInt16LE(2, 8); // 2 entries
  t.writeUInt16LE(0x0112, 10); // Orientation, SHORT, 1
  t.writeUInt16LE(3, 12);
  t.writeUInt32LE(1, 14);
  t.writeUInt16LE(orientation, 18);
  t.writeUInt16LE(0x8825, 22); // GPS IFD pointer, LONG, 1, offset 38
  t.writeUInt16LE(4, 24);
  t.writeUInt32LE(1, 26);
  t.writeUInt32LE(38, 30);
  t.writeUInt32LE(0, 34); // no next IFD
  t.writeUInt16LE(1, 38); // GPS IFD: 1 entry
  t.writeUInt16LE(0x0001, 40); // GPSLatitudeRef "N"
  t.writeUInt16LE(2, 42);
  t.writeUInt32LE(2, 44);
  t.write("N\0", 48, "latin1");
  t.writeUInt32LE(0, 52);
  t.write("GPSSECRET", 54, "latin1");
  return Buffer.concat([Buffer.from("Exif\0\0", "latin1"), t]);
}

const sof = () => {
  const d = Buffer.alloc(15);
  d.writeUInt8(8, 0);
  d.writeUInt16BE(4, 1); // height
  d.writeUInt16BE(6, 3); // width
  d.writeUInt8(3, 5);
  return d;
};
const scan = Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]);

function jpeg(orientation: number | null, extra: Buffer[] = []) {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0", "latin1")),
    ...(orientation === null ? [] : [seg(0xe1, exif(orientation))]),
    seg(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0<x:GPSLatitude>40.5</x:GPSLatitude>", "latin1")),
    seg(0xfe, Buffer.from("taken at home", "latin1")),
    ...extra,
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc0, sof()),
    scan,
  ]);
}

function crc32(buf: Buffer) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const ihdr = () => {
  const d = Buffer.alloc(13);
  d.writeUInt32BE(2, 0);
  d.writeUInt32BE(2, 4);
  d.writeUInt8(8, 8);
  d.writeUInt8(2, 9);
  return d;
};
const png = () =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr()),
    chunk("eXIf", Buffer.from("MM\0*GPSSECRET", "latin1")),
    chunk("tEXt", Buffer.from("Location\0GPSSECRET", "latin1")),
    chunk("IDAT", Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 1, 0, 1])),
    chunk("IEND", Buffer.alloc(0)),
  ]);

const has = (b: Buffer, s: string) => b.includes(Buffer.from(s, "latin1"));
const orientationOf = (b: Buffer) => {
  const i = b.indexOf(Buffer.from("Exif\0\0", "latin1"));
  if (i < 0) return null;
  const t = i + 6;
  const le = b.toString("latin1", t, t + 2) === "II";
  const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const ifd = t + u32(t + 4);
  for (let n = 0; n < u16(ifd); n++) if (u16(ifd + 2 + n * 12) === 0x0112) return u16(ifd + 2 + n * 12 + 8);
  return null;
};

// --- unit ----------------------------------------------------------------------------------------
test("a JPEG loses its location, XMP and comments but keeps the picture and its orientation", () => {
  const original = jpeg(6);
  assert.ok(has(original, "GPSSECRET") && has(original, "GPSLatitude"));
  const clean = stripMetadata(original, "image/jpeg");
  assert.ok(!has(clean, "GPSSECRET"), "GPS block is gone");
  assert.ok(!has(clean, "GPSLatitude"), "XMP location is gone");
  assert.ok(!has(clean, "taken at home"), "comment is gone");
  assert.equal(orientationOf(clean), 6, "rotation is kept, so the photo is not shown sideways");
  assert.ok(has(clean, "JFIF"));
  assert.deepEqual(clean.subarray(clean.length - scan.length), scan, "image data is untouched");
});

test("a JPEG without orientation gets no EXIF at all", () => {
  for (const o of [null, 1]) {
    const clean = stripMetadata(jpeg(o), "image/jpeg");
    assert.equal(clean.indexOf(Buffer.from("Exif\0\0", "latin1")), -1);
  }
});

test("a PNG loses its eXIf and text chunks", () => {
  const clean = stripMetadata(png(), "image/png");
  assert.ok(!has(clean, "GPSSECRET"));
  assert.ok(has(clean, "IHDR") && has(clean, "IDAT") && has(clean, "IEND"));
});

test("only what is needed to draw the picture survives: unknown blocks, JFIF thumbnails and trailing data go", () => {
  const thumbJfif = Buffer.concat([Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\x01\x01", "latin1"), Buffer.from("THUMBGPS", "latin1")]);
  const b = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, thumbJfif),
    seg(0xe3, Buffer.from("APP3 GPSSECRET", "latin1")),
    seg(0xef, Buffer.from("APP15 GPSSECRET", "latin1")),
    seg(0xe2, Buffer.from("ICC_PROFILE\0\x01\x01colour", "latin1")),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc0, sof()),
    scan,
    Buffer.from("trailing GPSSECRET appended after the end", "latin1"),
  ]);
  const clean = stripMetadata(b, "image/jpeg");
  assert.ok(!has(clean, "GPSSECRET") && !has(clean, "THUMBGPS"));
  assert.ok(has(clean, "ICC_PROFILE"), "colour profile is kept");
  assert.deepEqual(clean.subarray(clean.length - 2), Buffer.from([0xff, 0xd9]), "ends at the picture's end");
});

test("a progressive JPEG keeps every scan, and blocks between scans are cleaned too", () => {
  const scan2 = Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0x77, 0xff, 0xd0, 0x88]);
  const b = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xdb, Buffer.alloc(65, 1)),
    seg(0xc2, sof()),
    scan.subarray(0, scan.length - 2), // first scan, no end yet
    seg(0xc4, Buffer.alloc(20, 2)),
    seg(0xe1, exif(1)),
    scan2,
    Buffer.from([0xff, 0xd9]),
  ]);
  const clean = stripMetadata(b, "image/jpeg");
  assert.ok(!has(clean, "GPSSECRET"));
  assert.ok(clean.includes(scan.subarray(0, scan.length - 2)) && clean.includes(scan2), "both scans are kept unchanged");
  assert.ok(clean.includes(seg(0xc4, Buffer.alloc(20, 2))), "the table between scans is kept");
});

test("a PNG keeps only the chunks needed to draw it", () => {
  const b = Buffer.concat([png().subarray(0, png().length - 12), chunk("gpsL", Buffer.from("GPSSECRET", "latin1")), chunk("IEND", Buffer.alloc(0))]);
  const clean = stripMetadata(Buffer.concat([b, Buffer.from("GPSSECRET after end", "latin1")]), "image/png");
  assert.ok(!has(clean, "GPSSECRET"));
});

test("a broken file is refused instead of stored as it is", () => {
  assert.throws(() => stripMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2]), "image/jpeg"));
  assert.throws(() => stripMetadata(png().subarray(0, 30), "image/png"));
});

// --- end to end ----------------------------------------------------------------------------------
let api: TestApi;
let citizen: Headers;
before(async () => {
  api = await startTestApi();
  citizen = await api.signUpCitizen("exif@example.test");
});
after(async () => api.close());

test("an uploaded photo is stored without its location", async () => {
  const { id } = (await request(api.app).put("/api/photos/exif-1").set(citizen).set("Content-Type", "image/jpeg").send(jpeg(6)).expect(200)).body;
  const { rows } = await api.db.query("SELECT path FROM photo WHERE id=$1", [id]);
  const stored = (await api.server.ctx.photos.get(rows[0].path))!;
  assert.ok(!has(stored, "GPSSECRET"));
  assert.equal(orientationOf(stored), 6);
});
