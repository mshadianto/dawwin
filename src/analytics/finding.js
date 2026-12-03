// Draf Temuan dari hasil uji analitik (spec 004). Hanya teks ringkasan; isi baris tabel tidak pernah ikut.

const LABELS = {
  EXTRACT: "Penyaringan baris", DUPLICATES: "Uji duplikat", GAPS: "Uji nomor urut hilang", SEQUENCE: "Uji urutan", BENFORD: "Uji Benford",
  OUTLIERS: "Uji pencilan", FUZZYDUP: "Uji nama mirip", JOIN: "Pencocokan antartabel", STRATIFY: "Stratifikasi", AGE: "Analisis umur",
  SUMMARIZE: "Ringkasan per kelompok", CROSSTAB: "Tabulasi silang", TOP: "Nilai terbesar/terkecil", VERIFY: "Verifikasi data", STATISTICS: "Statistik",
  SORT: "Pengurutan", APPEND: "Penggabungan tabel", "SAMPLE RANDOM": "Sampel acak", "SAMPLE INTERVAL": "Sampel sistematis", "SAMPLE MUS": "Sampel MUS",
  "SIZE MUS": "Ukuran sampel MUS", "SIZE ATTRIBUTE": "Ukuran sampel atribut", "EVALUATE MUS": "Evaluasi sampel MUS", "EVALUATE ATTRIBUTE": "Evaluasi sampel atribut",
};

export function testLabel(command) {
  const words = String(command || "").trim().toUpperCase().split(/\s+/);
  return LABELS[`${words[0]} ${words[1]}`] || LABELS[words[0]] || "Uji analitik";
}

/** ID berikutnya: nomor terbesar berpola F<angka> + 1 (aman setelah ada temuan yang dihapus). */
export function nextFindingId(findings) {
  let max = 0;
  for (const f of findings || []) { const m = /^F(\d+)$/.exec(String(f?.id ?? "")); if (m) max = Math.max(max, Number(m[1])); }
  return "F" + String(max + 1).padStart(3, "0");
}

const count = n => (typeof n === "number" ? n.toLocaleString("id-ID") : "-");

/** {title, condition}. Teks perintah (bisa memuat literal filter) hanya ikut bila diminta. */
export function findingDraft(table, { includeCommand = false } = {}) {
  const meta = table.meta || {}, label = testLabel(meta.command);
  const lines = [
    `${label} atas tabel ${meta.source || "-"} (${count(meta.rowsIn)} baris) menghasilkan ${count(table.rows.length)} baris pada tabel hasil ${table.name}.`,
    meta.note || "",
    includeCommand && meta.command ? `Perintah: ${meta.command}` : "",
    meta.at ? `Dijalankan ${String(meta.at).slice(0, 10)} dengan DAWWIN Data Analytics.` : "",
  ];
  return { title: `[Analitik] ${label} pada ${meta.source || table.name}`, condition: lines.filter(Boolean).join("\n") };
}

export function newFinding(id, { title, condition }, today) {
  return {
    id, title: String(title || "").slice(0, 200), rating: "medium", domain: "", cosoComponents: [], riskCategories: [],
    condition: String(condition || "").slice(0, 5000), criteria: "", cause: "", effect: "", recommendation: "",
    managementResponse: "", targetDate: "", pic: "", status: "open", createdDate: today,
  };
}
