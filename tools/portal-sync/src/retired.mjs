// 退店したセラピスト（オーナーの連絡で足す）。新しい出勤・写真・紹介・日記の転載・本人アカウントへの投稿の対象から外す。
// 過去の記録や、すでに出た掲載は消さない（消せない掲載は docs の「残っている掲載」で追う）。
// config.local.json の retired に名前を足すこともできる。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const RETIRED = ["ななお"]; // 2026-12-01 退店（オーナーの連絡）

export function retiredNames() {
  try {
    const c = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "config.local.json"), "utf8"));
    return [...new Set([...RETIRED, ...(Array.isArray(c.retired) ? c.retired : [])])];
  } catch { return [...RETIRED]; }
}
export const isRetired = (name, list = retiredNames()) => !!name && list.includes(String(name).trim());
