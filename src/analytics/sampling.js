// Sampling statistik audit (spec 004): faktor keyakinan Poisson, ukuran sampel, evaluasi hasil.
// Semua pembulatan konservatif (ke arah sampel lebih besar / batas atas lebih tinggi).

import { columnIndex, makeTable, round4, sum } from "./table.js";

const fmt = n => (typeof n === "number" ? n.toLocaleString("id-ID", { maximumFractionDigits: 2 }) : String(n));
const ceil2 = x => Math.ceil(x * 100 - 1e-7) / 100;
const param = (rows, to, meta) => makeTable(to, [{ name: "parameter", type: "text" }, { name: "nilai", type: "number" }], rows, meta);

function lgamma(x) {
  const g = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, t = x + 5.5, s = 1.000000000190015;
  t -= (x + 0.5) * Math.log(t);
  for (const c of g) s += c / ++y;
  return -t + Math.log((2.5066282746310005 * s) / x);
}

/** Gamma tak lengkap atas teregulasi Q(a, x). P(X <= k; λ) Poisson = Q(k + 1, λ). */
export function gammaQ(a, x) {
  if (x <= 0) return 1;
  const front = Math.exp(-x + a * Math.log(x) - lgamma(a));
  if (x < a + 1) {
    let ap = a, total = 1 / a, del = total;
    for (let n = 0; n < 2000; n++) { ap++; del *= x / ap; total += del; if (Math.abs(del) < Math.abs(total) * 1e-15) break; }
    return 1 - total * front;
  }
  let b = x + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 2000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b; if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c; if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-15) break;
  }
  return front * h;
}

// f menurun terhadap x; cari akar f(x) = 0 di [lo, hi].
function bisect(f, lo, hi) {
  for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (f(mid) > 0) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

function confidenceOf(percent, command) {
  if (!(percent >= 50 && percent <= 99.9)) throw new Error(`${command}: CONFIDENCE dalam persen, antara 50 dan 99,9.`);
  return percent / 100;
}

/** Faktor keandalan untuk k salah saji pada keyakinan C (persen). 95%: 3,00; 4,75; 6,30; 7,76 ... */
export function reliabilityFactor(k, confidence) {
  const risk = 1 - confidence / 100;
  return ceil2(bisect(l => gammaQ(k + 1, l) - risk, 0, 50 + 5 * k));
}

/** Faktor keyakinan untuk rasio salah saji diharapkan / tertoleransi. 95%: 0 → 3,00; 0,1 → 3,68; 0,5 → 11,54. */
export function confidenceFactor(ratio, confidence) {
  const risk = 1 - confidence / 100;
  return ceil2(bisect(l => gammaQ(ratio * l + 1, l) - risk, 0, 100000));
}

/** P(X <= k) untuk X ~ Binomial(n, p), dihitung di ruang log agar tidak underflow. */
export function binomCDF(k, n, p) {
  if (k >= n) return 1;
  if (p <= 0) return 1;
  if (p >= 1) return 0;
  const lp = Math.log(p), lq = Math.log1p(-p);
  let logC = 0, total = 0;
  for (let i = 0; i <= k; i++) {
    if (i) logC += Math.log(n - i + 1) - Math.log(i);
    total += Math.exp(logC + i * lp + (n - i) * lq);
  }
  return Math.min(1, total);
}

function positivePopulation(table, field, command) {
  const f = columnIndex(table, field);
  if (table.columns[f].type !== "number") throw new Error(`${command}: field ${table.columns[f].name} harus bertipe angka.`);
  const values = table.rows.map(r => r[f]).filter(v => typeof v === "number" && v > 0);
  return { f, total: sum(values), count: values.length };
}

export function sizeMUS(table, { field, confidence = 95, tolerable, expected = 0, to }) {
  confidenceOf(confidence, "SIZE MUS");
  const { total, count } = positivePopulation(table, field, "SIZE MUS");
  if (!(total > 0)) throw new Error("SIZE MUS: tidak ada nilai positif di field itu.");
  if (!(tolerable > 0)) throw new Error("SIZE MUS: TOLERABLE (salah saji tertoleransi) harus lebih dari 0.");
  if (!(expected >= 0) || expected >= tolerable) throw new Error("SIZE MUS: EXPECTED harus 0 atau lebih dan kurang dari TOLERABLE.");
  const ratio = expected / tolerable;
  if (ratio > 0.9) throw new Error("SIZE MUS: EXPECTED lebih dari 90% TOLERABLE; sampling tidak efisien, pertimbangkan uji menyeluruh.");
  const factor = confidenceFactor(ratio, confidence);
  const interval = Math.floor((tolerable / factor) * 1e4) / 1e4;
  const size = Math.max(1, Math.ceil((total * factor) / tolerable - 1e-9));
  const warn = tolerable >= total ? " PERHATIAN: TOLERABLE >= populasi, sampel hanya 1; periksa angka materialitas." : "";
  return param([["populasi", total], ["baris_positif", count], ["keyakinan_persen", confidence], ["salah_saji_tertoleransi", tolerable],
    ["salah_saji_diharapkan", expected], ["faktor_keyakinan", factor], ["interval_sampel", interval], ["ukuran_sampel", size]], to, {
    note: `MUS ${confidence}%: populasi ${fmt(total)}, tertoleransi ${fmt(tolerable)}, diharapkan ${fmt(expected)}. Faktor keyakinan ${factor}, interval ${fmt(interval)}, ukuran sampel ${fmt(size)}.${warn} Lanjutkan dengan SAMPLE MUS ... SIZE %ukuran_sampel%.`,
    stats: { population: total, factor, interval, size }, vars: { ukuran_sampel: size, interval_sampel: interval },
  });
}

const percent = (v, name, command, max = 100) => {
  if (!(v >= 0 && v <= max)) throw new Error(`${command}: ${name} dalam persen (0 sampai ${max}).`);
  return v / 100;
};

export function sizeAttribute(table, { confidence = 95, tolerable, expected = 0, to }) {
  const risk = 1 - confidenceOf(confidence, "SIZE ATTRIBUTE");
  const tr = percent(tolerable, "TOLERABLE", "SIZE ATTRIBUTE", 50), er = percent(expected, "EXPECTED", "SIZE ATTRIBUTE", 50);
  if (!(tr > 0)) throw new Error("SIZE ATTRIBUTE: TOLERABLE harus lebih dari 0.");
  if (er >= tr) throw new Error("SIZE ATTRIBUTE: EXPECTED harus kurang dari TOLERABLE.");
  let size = 0, allowed = 0;
  for (let n = 1; n <= 5000; n++) {
    const k = Math.ceil(er * n - 1e-9) || 0;
    if (binomCDF(k, n, tr) <= risk) { size = n; allowed = k; break; }
  }
  if (!size) throw new Error("SIZE ATTRIBUTE: ukuran sampel melebihi 5.000. Naikkan TOLERABLE atau turunkan EXPECTED.");
  const pop = table.rows.length;
  return param([["populasi_baris", pop], ["keyakinan_persen", confidence], ["tingkat_tertoleransi_persen", tolerable], ["tingkat_diharapkan_persen", expected],
    ["ukuran_sampel", size], ["penyimpangan_diizinkan", allowed]], to, {
    note: `Atribut ${confidence}%: tertoleransi ${tolerable}%, diharapkan ${expected}%. Ukuran sampel ${fmt(size)}, maksimal ${allowed} penyimpangan. Tanpa koreksi populasi terbatas.${size > pop ? ` PERHATIAN: melebihi populasi (${fmt(pop)} baris); uji seluruh populasi.` : ""}`,
    stats: { size, allowed }, vars: { ukuran_sampel: size },
  });
}

/** Evaluasi MUS (batas Stringer). Lihat spec 004 untuk rumus dan contoh hitung tangan. */
export function evaluateMUS(table, { field, audited, interval, confidence = 95, tolerable, population, to }) {
  confidenceOf(confidence, "EVALUATE MUS");
  const b = columnIndex(table, field), a = columnIndex(table, audited);
  for (const i of [b, a]) if (table.columns[i].type !== "number") throw new Error(`EVALUATE MUS: field ${table.columns[i].name} harus bertipe angka.`);
  if (!(interval > 0)) throw new Error("EVALUATE MUS: INTERVAL harus lebih dari 0 (lihat catatan SAMPLE MUS).");
  let skipped = 0, unaudited = 0, items = 0, impliedPoints = 0, overTaint = 0;
  const errors = [];
  table.rows.forEach((row, n) => {
    const book = row[b], aud = row[a];
    if (typeof book !== "number" || book <= 0) { skipped++; return; }
    if (typeof aud !== "number") { unaudited++; return; }
    items++;
    impliedPoints += book >= interval ? book / interval : 1;
    const diff = round4(book - aud);
    if (!diff) return;
    const taint = diff / book;
    if (taint > 1) overTaint++;
    errors.push({ n: n + 1, book, aud, diff, taint, top: book >= interval });
  });
  if (unaudited) throw new Error(`EVALUATE MUS: ${fmt(unaudited)} baris belum punya nilai audit di field ${table.columns[a].name}. Lengkapi dulu hasil pengujian sampel.`);
  if (!items) throw new Error("EVALUATE MUS: tidak ada baris bernilai buku positif.");

  const basic = reliabilityFactor(0, confidence) * interval;
  const over = errors.filter(e => !e.top && e.taint > 0).sort((x, y) => y.taint - x.taint || x.n - y.n);
  let projected = 0, allowance = 0, prev = reliabilityFactor(0, confidence);
  over.forEach((e, i) => {
    const rf = reliabilityFactor(i + 1, confidence);
    e.projection = e.taint * interval;
    e.allowance = (rf - prev - 1) * e.taint * interval;
    prev = rf;
    projected += e.projection; allowance += e.allowance;
  });
  let knownOver = 0, under = 0;
  for (const e of errors) {
    if (e.top) { e.projection = e.diff; e.allowance = 0; if (e.diff > 0) knownOver += e.diff; else under += -e.diff; }
    else if (e.taint < 0) { e.projection = e.taint * interval; e.allowance = 0; under += -e.projection; }
  }
  const upper = basic + projected + allowance + knownOver;
  const rows = errors.sort((x, y) => x.n - y.n).map(e => [e.n, e.book, e.aud, e.diff, round4(e.taint), e.top ? "strata atas (diketahui)" : e.taint > 0 ? "lebih saji" : "kurang saji", round4(e.projection), round4(e.allowance)]);
  const warnings = [];
  if (overTaint) warnings.push(`${fmt(overTaint)} baris bertainting > 100% (nilai audit negatif); presisi dasar mengasumsikan tainting maksimum 100%.`);
  if (population !== undefined) {
    if (!(population > 0)) throw new Error("EVALUATE MUS: POPULATION harus lebih dari 0.");
    const expectedPoints = population / interval;
    if (Math.abs(impliedPoints - expectedPoints) > Math.max(2, 0.1 * expectedPoints)) warnings.push(`sampel menyiratkan ${fmt(round4(impliedPoints))} titik, sedangkan populasi / interval = ${fmt(round4(expectedPoints))}. INTERVAL atau tabel sampel mungkin tidak cocok.`);
  }
  const acceptable = tolerable === undefined ? null : upper <= tolerable;
  let conclusion = "";
  if (acceptable !== null) conclusion = acceptable ? ` Batas atas <= tertoleransi (${fmt(tolerable)}): saldo DAPAT DITERIMA pada keyakinan ${confidence}%.` : ` Batas atas > tertoleransi (${fmt(tolerable)}): saldo TIDAK dapat diterima tanpa perluasan pengujian atau koreksi.`;
  return makeTable(to, [{ name: "no_baris", type: "number" }, { name: "nilai_buku", type: "number" }, { name: "nilai_audit", type: "number" }, { name: "selisih", type: "number" },
    { name: "tainting", type: "number" }, { name: "jenis", type: "text" }, { name: "proyeksi", type: "number" }, { name: "cadangan_tambahan", type: "number" }], rows, {
    note: `Evaluasi MUS ${confidence}%, interval ${fmt(interval)}: ${fmt(items)} baris diuji, ${fmt(errors.length)} bersalah saji${skipped ? `, ${fmt(skipped)} baris tanpa nilai buku positif dilewati` : ""}. Presisi dasar ${fmt(round4(basic))} + proyeksi ${fmt(round4(projected))} + cadangan tambahan ${fmt(round4(allowance))} + lebih saji strata atas ${fmt(round4(knownOver))} = BATAS ATAS SALAH SAJI ${fmt(round4(upper))}.${under ? ` Proyeksi kurang saji ${fmt(round4(under))} (dilaporkan terpisah, tidak mengurangi batas atas).` : ""}${conclusion}${warnings.length ? ` PERHATIAN: ${warnings.join(" ")}` : ""}`,
    stats: { items, errors: errors.length, basicPrecision: round4(basic), projected: round4(projected), allowance: round4(allowance), knownOver: round4(knownOver), understatement: round4(under), upperLimit: round4(upper), acceptable, warnings },
  });
}

/** Batas atas tingkat penyimpangan (Clopper-Pearson satu sisi), sebagai proporsi. */
export function upperDeviationRate(errors, size, confidence) {
  if (errors >= size) return 1;
  const risk = 1 - confidence / 100;
  return bisect(p => binomCDF(errors, size, p) - risk, 0, 1);
}

export function evaluateAttribute(table, { errors, predicate, size, confidence = 95, tolerable, to }) {
  confidenceOf(confidence, "EVALUATE ATTRIBUTE");
  if ((errors === undefined) === !predicate) throw new Error("EVALUATE ATTRIBUTE: isi tepat salah satu: ERRORS jumlah, atau IF syarat penyimpangan.");
  const n = size ?? table.rows.length;
  if (!Number.isInteger(n) || n < 1) throw new Error("EVALUATE ATTRIBUTE: ukuran sampel (SIZE atau jumlah baris tabel) harus bilangan bulat positif.");
  let k = errors;
  if (predicate) {
    k = 0;
    for (const row of table.rows) if (predicate(row)) k++;
    if (n < table.rows.length) throw new Error("EVALUATE ATTRIBUTE: SIZE lebih kecil dari jumlah baris tabel yang dievaluasi dengan IF.");
  }
  if (!Number.isInteger(k) || k < 0) throw new Error("EVALUATE ATTRIBUTE: ERRORS harus bilangan bulat 0 atau lebih.");
  if (k > n) throw new Error("EVALUATE ATTRIBUTE: jumlah penyimpangan melebihi ukuran sampel.");
  const exact = upperDeviationRate(k, n, confidence);
  const upper = Math.min(100, Math.ceil(exact * 10000 - 1e-7) / 100);
  let conclusion = "", acceptable = null;
  if (tolerable !== undefined) {
    percent(tolerable, "TOLERABLE", "EVALUATE ATTRIBUTE");
    acceptable = exact * 100 <= tolerable;
    conclusion = acceptable ? ` Batas atas <= tertoleransi (${tolerable}%): pengendalian DAPAT DIANDALKAN pada keyakinan ${confidence}%.` : ` Batas atas > tertoleransi (${tolerable}%): pengendalian TIDAK dapat diandalkan sesuai rencana.`;
  }
  return param([["ukuran_sampel", n], ["penyimpangan", k], ["tingkat_sampel_persen", round4((k / n) * 100)], ["keyakinan_persen", confidence], ["batas_atas_persen", upper]], to, {
    note: `Atribut ${confidence}%: ${fmt(k)} penyimpangan dari ${fmt(n)} sampel (${fmt(round4((k / n) * 100))}%). Batas atas tingkat penyimpangan ${fmt(upper)}%.${conclusion}`,
    stats: { size: n, errors: k, upperPercent: upper, acceptable },
  });
}
