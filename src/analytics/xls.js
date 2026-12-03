// Pembaca .xls (Excel 97-2003, BIFF8) minimal (spec 004): kontainer CFB + rekaman BIFF.
// Berkas diperlakukan tidak tepercaya: setiap offset dicek, rantai sektor dibatasi, ukuran dibatasi.

import { BUILTIN_DATE, MAX_CELLS, isDateFormat, plainNumber, serialToDate } from "./xlsx.js";

const MAX_STREAM = 100 * 1024 * 1024;
const MAX_SHEETS = 1000;
const END = 0xfffffffe, FREE = 0xffffffff;
const bad = (why = "") => new Error(`Berkas .xls rusak atau tidak lengkap${why ? ` (${why})` : ""}. Buka di Excel lalu simpan ulang sebagai .xlsx.`);

function view(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const need = (o, n) => { if (o < 0 || o + n > bytes.length) throw bad("data terpotong"); };
  return {
    u8: o => { need(o, 1); return bytes[o]; },
    u16: o => { need(o, 2); return dv.getUint16(o, true); },
    u32: o => { need(o, 4); return dv.getUint32(o, true); },
    f64: o => { need(o, 8); return dv.getFloat64(o, true); },
  };
}

/** Ambil stream Workbook dari kontainer CFB. */
function workbookStream(bytes) {
  const v = view(bytes);
  if (bytes.length < 512 || v.u32(0) !== 0xe011cfd0 || v.u32(4) !== 0xe11ab1a1) throw new Error("Berkas bukan .xls yang valid.");
  const shift = v.u16(30), miniShift = v.u16(32);
  if ((shift !== 9 && shift !== 12) || miniShift !== 6) throw bad("ukuran sektor tidak dikenal");
  const size = 1 << shift, perSector = size >>> 2;
  const maxSectors = Math.ceil(bytes.length / size) + 1;
  const offsetOf = sid => { const o = (sid + 1) * size; if (sid >= maxSectors || o + size > bytes.length + size) throw bad("sektor di luar berkas"); return o; };

  // Daftar sektor FAT: 109 di header + rantai DIFAT.
  const fatSectors = [];
  for (let i = 0; i < 109; i++) { const s = v.u32(76 + i * 4); if (s !== FREE && s !== END) fatSectors.push(s); }
  let difat = v.u32(68), guard = 0;
  while (difat !== END && difat !== FREE) {
    if (++guard > maxSectors) throw bad("rantai DIFAT berulang");
    const o = offsetOf(difat);
    for (let i = 0; i < perSector - 1; i++) { const s = v.u32(o + i * 4); if (s !== FREE && s !== END) fatSectors.push(s); }
    difat = v.u32(o + (perSector - 1) * 4);
  }
  if (fatSectors.length > maxSectors) throw bad("FAT terlalu besar");
  const fat = new Uint32Array(fatSectors.length * perSector);
  fatSectors.forEach((s, n) => { const o = offsetOf(s); for (let i = 0; i < perSector; i++) fat[n * perSector + i] = v.u32(o + i * 4); });

  const chain = (start, table, limit) => {
    const out = [];
    let s = start;
    while (s !== END && s !== FREE) {
      if (s >= table.length || out.length > limit) throw bad("rantai sektor tidak valid");
      out.push(s);
      s = table[s];
    }
    return out;
  };
  const readChain = (start, length) => {
    const sectors = chain(start, fat, maxSectors);
    const total = length === undefined ? sectors.length * size : length;
    if (total > MAX_STREAM) throw new Error("Berkas .xls terlalu besar (batas 100 MB).");
    if (total > sectors.length * size) throw bad("stream lebih pendek dari ukurannya");
    const out = new Uint8Array(total);
    for (let i = 0, done = 0; done < total; i++) {
      const o = offsetOf(sectors[i]), n = Math.min(size, total - done);
      if (o + n > bytes.length) throw bad("data terpotong");
      out.set(bytes.subarray(o, o + n), done);
      done += n;
    }
    return out;
  };

  const dir = readChain(v.u32(48));
  const dv = view(dir);
  let root = null, book = null;
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const type = dv.u8(o + 66), nameLen = dv.u16(o + 64);
    if (!type || nameLen < 2 || nameLen > 64) continue;
    let name = "";
    for (let i = 0; i < nameLen - 2; i += 2) name += String.fromCharCode(dv.u16(o + i));
    const entry = { start: dv.u32(o + 116), size: dv.u32(o + 120), high: dv.u32(o + 124) };
    if (type === 5) root = entry;
    else if (type === 2 && (name === "Workbook" || (name === "Book" && !book))) book = entry;
  }
  if (!book) throw new Error("Berkas .xls ini tidak berisi buku kerja Excel. Simpan ulang sebagai .xlsx.");
  if (book.high || book.size > MAX_STREAM) throw new Error("Berkas .xls terlalu besar (batas 100 MB).");
  if (book.size >= v.u32(56)) return readChain(book.start, book.size);

  // Stream kecil: disimpan di mini stream milik root.
  if (!root) throw bad("root tidak ada");
  const mini = readChain(root.start, Math.min(root.size, MAX_STREAM));
  const miniFatBytes = readChain(v.u32(60));
  const mv = view(miniFatBytes), miniFat = new Uint32Array(miniFatBytes.length >>> 2);
  for (let i = 0; i < miniFat.length; i++) miniFat[i] = mv.u32(i * 4);
  const sectors = chain(book.start, miniFat, miniFat.length);
  const out = new Uint8Array(book.size);
  for (let i = 0, done = 0; done < book.size; i++) {
    if (i >= sectors.length) throw bad("stream lebih pendek dari ukurannya");
    const o = sectors[i] * 64, n = Math.min(64, book.size - done);
    if (o + n > mini.length) throw bad("data terpotong");
    out.set(mini.subarray(o, o + n), done);
    done += n;
  }
  return out;
}

const utf16 = new TextDecoder("utf-16le");
function chars(bytes, offset, count, wide) {
  if (wide) return utf16.decode(bytes.subarray(offset, offset + count * 2));
  let s = "";
  for (let i = 0; i < count; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(offset + i, offset + Math.min(count, i + 8192)));
  return s;
}

/** String Unicode BIFF8 yang seluruhnya berada dalam satu rekaman. lenBytes: 1 (BOUNDSHEET) atau 2. */
function inlineString(bytes, v, o, end, lenBytes) {
  const cch = lenBytes === 1 ? v.u8(o) : v.u16(o);
  const flags = v.u8(o + lenBytes);
  let p = o + lenBytes + 1;
  if (flags & 8) p += 2;
  if (flags & 4) p += 4;
  const wide = flags & 1, n = cch * (wide ? 2 : 1);
  if (p + n > end) throw bad("teks terpotong");
  return chars(bytes, p, cch, wide);
}

/** SST: string boleh menyambung ke rekaman CONTINUE; tiap sambungan data karakter diawali byte opsi baru. */
function readSST(bytes, v, segments) {
  let seg = 0, p = segments[0].start + 8;
  const total = v.u32(segments[0].start + 4);
  const advance = () => { if (++seg >= segments.length) throw bad("tabel teks terpotong"); p = segments[seg].start; };
  const skip = n => { while (n > 0) { const room = segments[seg].end - p; if (room <= 0) { advance(); continue; } const k = Math.min(room, n); p += k; n -= k; } };
  const out = [];
  if (total > bytes.length) throw bad("jumlah teks tidak masuk akal");
  for (let i = 0; i < total; i++) {
    if (p >= segments[seg].end) advance();
    const cch = v.u16(p), flags = v.u8(p + 2);
    p += 3;
    let runs = 0, ext = 0;
    if (flags & 8) { runs = v.u16(p); p += 2; }
    if (flags & 4) { ext = v.u32(p); p += 4; }
    let wide = flags & 1, left = cch, text = "";
    while (left > 0) {
      if (p >= segments[seg].end) { advance(); wide = v.u8(p) & 1; p += 1; }
      const take = Math.min(left, Math.floor((segments[seg].end - p) / (wide ? 2 : 1)));
      if (take <= 0) throw bad("teks terpotong");
      text += chars(bytes, p, take, wide);
      p += take * (wide ? 2 : 1);
      left -= take;
    }
    skip(runs * 4 + ext);
    out.push(text);
  }
  return out;
}

function rk(raw) {
  let n;
  if (raw & 2) n = raw >> 2;
  else { const b = new DataView(new ArrayBuffer(8)); b.setUint32(4, raw & 0xfffffffc, true); n = b.getFloat64(0, true); }
  return raw & 1 ? n / 100 : n;
}

const numberText = n => (Number.isFinite(n) ? plainNumber(String(Number(n.toPrecision(15)))) : "");

/**
 * ArrayBuffer/Uint8Array -> {sheetNames, sheet, headers, rows}; bentuk sama dengan readXLSX.
 * Membaca lembar kerja pertama (atau `sheetName`). Hanya nilai tersimpan, bukan formula.
 */
export function readXLS(input, { sheetName, maxRows = 500000 } = {}) {
  const file = input instanceof Uint8Array ? input : new Uint8Array(input);
  const bytes = workbookStream(file);
  const v = view(bytes);

  // Lintasan 1: rekaman global.
  const sheets = [], formats = new Map(), xfs = [];
  let date1904 = false, sst = null, p = 0, first = true;
  while (p + 4 <= bytes.length) {
    const id = v.u16(p), len = v.u16(p + 2), d = p + 4, end = d + len;
    if (end > bytes.length) throw bad("rekaman terpotong");
    if (first) {
      if (id !== 0x0809) throw new Error("Berkas .xls versi lama (sebelum Excel 97) belum didukung. Simpan ulang sebagai .xlsx.");
      if (v.u16(d) !== 0x0600) throw new Error("Berkas .xls versi lama (Excel 95 atau sebelumnya) belum didukung. Simpan ulang sebagai .xlsx.");
      first = false;
    } else if (id === 0x002f) throw new Error("Berkas .xls ini berkata sandi. Hapus kata sandinya di Excel lalu impor ulang.");
    else if (id === 0x0022) date1904 = v.u16(d) === 1;
    else if (id === 0x041e) formats.set(v.u16(d), inlineString(bytes, v, d + 2, end, 2));
    else if (id === 0x00e0) xfs.push(v.u16(d + 2));
    else if (id === 0x0085) { if (sheets.length >= MAX_SHEETS) throw bad("terlalu banyak lembar"); sheets.push({ offset: v.u32(d), type: v.u8(d + 5), name: inlineString(bytes, v, d + 6, end, 1) }); }
    else if (id === 0x00fc) {
      const segments = [{ start: d, end }];
      let q = end;
      while (q + 4 <= bytes.length && v.u16(q) === 0x003c) { const l = v.u16(q + 2); if (q + 4 + l > bytes.length) throw bad("rekaman terpotong"); segments.push({ start: q + 4, end: q + 4 + l }); q += 4 + l; }
      sst = readSST(bytes, v, segments);
      p = q;
      continue;
    } else if (id === 0x000a) break;
    p = end;
  }
  const worksheets = sheets.filter(s => s.type === 0);
  if (!worksheets.length) throw new Error("Berkas .xls tidak punya lembar kerja.");
  const chosen = sheetName ? worksheets.find(s => s.name === sheetName) : worksheets[0];
  if (!chosen) throw new Error(`Lembar "${sheetName}" tidak ada. Tersedia: ${worksheets.map(s => s.name).join(", ")}`);
  const isDate = xfs.map(f => BUILTIN_DATE.has(f) || (formats.has(f) && isDateFormat(formats.get(f))));
  const numeric = (n, xf) => (isDate[xf] ? serialToDate(n, date1904) : numberText(n));

  // Lintasan 2: sel pada lembar terpilih.
  const grid = new Map();
  let width = 0, pending = null;
  const put = (r, c, value) => {
    if (c >= 16384 || value === "" || value === undefined) return;
    let row = grid.get(r);
    if (!row) { if (grid.size > maxRows) throw new Error(`Lembar berisi lebih dari ${maxRows.toLocaleString("id-ID")} baris.`); row = []; grid.set(r, row); }
    row[c] = value;
    if (c + 1 > width) width = c + 1;
  };
  p = chosen.offset;
  if (p + 4 > bytes.length || v.u16(p) !== 0x0809) throw bad("lembar tidak ditemukan");
  let depth = 0;
  while (p + 4 <= bytes.length) {
    const id = v.u16(p), len = v.u16(p + 2), d = p + 4, end = d + len;
    if (end > bytes.length) throw bad("rekaman terpotong");
    if (id === 0x0809) depth++;
    else if (id === 0x000a) { if (--depth <= 0) break; }
    else if (depth === 1) {
      if (id === 0x00fd) put(v.u16(d), v.u16(d + 2), sst?.[v.u32(d + 6)] ?? "");
      else if (id === 0x0204 || id === 0x00d6) put(v.u16(d), v.u16(d + 2), inlineString(bytes, v, d + 6, end, 2));
      else if (id === 0x0203) put(v.u16(d), v.u16(d + 2), numeric(v.f64(d + 6), v.u16(d + 4)));
      else if (id === 0x027e) put(v.u16(d), v.u16(d + 2), numeric(rk(v.u32(d + 6)), v.u16(d + 4)));
      else if (id === 0x00bd) {
        const r = v.u16(d);
        let c = v.u16(d + 2);
        for (let o = d + 4; o + 6 <= end - 2; o += 6, c++) put(r, c, numeric(rk(v.u32(o + 2)), v.u16(o)));
      } else if (id === 0x0205) { if (!v.u8(d + 7)) put(v.u16(d), v.u16(d + 2), v.u8(d + 6) ? "TRUE" : "FALSE"); }
      else if (id === 0x0006) {
        const r = v.u16(d), c = v.u16(d + 2), xf = v.u16(d + 4);
        if (v.u16(d + 12) === 0xffff) {
          const kind = v.u8(d + 6);
          if (kind === 0) pending = { r, c };
          else if (kind === 1) put(r, c, v.u8(d + 8) ? "TRUE" : "FALSE");
        } else put(r, c, numeric(v.f64(d + 6), xf));
      } else if (id === 0x0207 && pending) { put(pending.r, pending.c, inlineString(bytes, v, d, end, 2)); pending = null; }
    }
    p = end;
  }
  const names = worksheets.map(s => s.name);
  const ordered = [...grid.entries()].filter(([, row]) => row.some(x => x !== undefined && String(x).trim() !== "")).sort((a, b) => a[0] - b[0]).map(([, row]) => row);
  if (!ordered.length) return { sheetNames: names, sheet: chosen.name, headers: [], rows: [] };
  if (ordered.length * width > MAX_CELLS) throw new Error("Lembar terlalu lebar untuk jumlah barisnya (lebih dari 20 juta sel). Hapus kolom kosong di kanan lalu impor ulang.");
  const fill = r => Array.from({ length: width }, (_, i) => (r[i] === undefined ? "" : String(r[i])));
  return { sheetNames: names, sheet: chosen.name, headers: fill(ordered[0]).map(h => h.trim()), rows: ordered.slice(1).map(fill) };
}
