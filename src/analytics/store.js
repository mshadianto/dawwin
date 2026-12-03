// Penyimpanan tabel Tahlil di browser (spec 004): IndexedDB, opt-in, satu database per tenant + pengguna.
// Tidak ada penghapusan implisit: hanya tabel yang berubah ditulis; hapus hanya atas tindakan pengguna.

import { scopedKey } from "../lib/tenantScope.js";

export const PERSIST_FLAG = "dawwin-tahlil-simpan";

export function databaseName(userId) {
  return `${scopedKey("dawwin-tahlil")}${userId ? `:${userId}` : ""}`;
}

/** Tabel yang perlu ditulis: yang baru atau objeknya berganti sejak penyimpanan terakhir. */
export function planSave(saved, next) {
  const put = [];
  for (const [name, table] of next) if (saved.get(name) !== table) put.push(table);
  return put;
}

const idb = () => (typeof indexedDB === "undefined" ? null : indexedDB);
const wait = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error || new Error("IndexedDB gagal")); });
const done = tx => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error || new Error("IndexedDB gagal")); tx.onabort = () => reject(tx.error || new Error("Penyimpanan browser penuh atau diblokir")); });

async function open(name) {
  const factory = idb();
  if (!factory) throw new Error("Browser ini tidak menyediakan penyimpanan lokal (IndexedDB).");
  const request = factory.open(name, 1);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains("tables")) db.createObjectStore("tables", { keyPath: "name" });
    if (!db.objectStoreNames.contains("state")) db.createObjectStore("state");
  };
  return wait(request);
}

async function withDb(name, mode, fn) {
  const db = await open(name);
  try {
    const tx = db.transaction(["tables", "state"], mode);
    const result = fn(tx.objectStore("tables"), tx.objectStore("state"));
    await done(tx);
    return result;
  } finally { db.close(); }
}

/** {tables: [...], state: {current, log} | null} */
export async function loadAll(name) {
  const db = await open(name);
  try {
    const tx = db.transaction(["tables", "state"], "readonly");
    const [tables, state] = await Promise.all([wait(tx.objectStore("tables").getAll()), wait(tx.objectStore("state").get("sesi"))]);
    return { tables: Array.isArray(tables) ? tables.filter(t => t && typeof t.name === "string" && Array.isArray(t.columns) && Array.isArray(t.rows) && t.meta) : [], state: state || null };
  } finally { db.close(); }
}

export const saveTables = (name, tables, state) => withDb(name, "readwrite", (t, s) => { for (const table of tables) t.put(table); if (state) s.put(state, "sesi"); });
export const removeTable = (name, tableName) => withDb(name, "readwrite", t => { t.delete(tableName); });

export async function destroy(name) {
  const factory = idb();
  if (!factory) return;
  await new Promise((resolve, reject) => { const r = factory.deleteDatabase(name); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error); r.onblocked = () => resolve(); });
}
