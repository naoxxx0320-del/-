// 本日満了の印
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fullNames, withoutFull } from "../src/full-today.mjs";

test("本日満了：その営業日の印だけ効く", () => {
  const f = join(mkdtempSync(join(tmpdir(), "full-")), "full-today.json");
  writeFileSync(f, JSON.stringify({ date: "2026-12-02", names: ["さら"] }));
  assert.deepEqual(fullNames("2026-12-02", f), ["さら"]);
  assert.deepEqual(fullNames("2026-12-03", f), []);
  assert.deepEqual(fullNames("2026-12-02", f + ".none"), []);
});

test("本日満了の人の空きは出さない", () => {
  const w = [{ name: "さら", start: 960, end: 1110 }, { name: "みか", start: 1170, end: 1500 }];
  assert.deepEqual(withoutFull(w, ["さら"]).map((x) => x.name), ["みか"]);
  assert.equal(withoutFull(w, []).length, 2);
});

import { withArrivals } from "../src/full-today.mjs";
test("出勤した：出勤表より早く着いた人は、その時刻から出勤中として扱う", () => {
  const t = [{ name: "みか", start: 1170, end: 1560 }, { name: "あい", start: 720, end: 1200 }];
  const r = withArrivals(t, { みか: 1149, あい: 800 });
  assert.equal(r[0].start, 1149);
  assert.equal(r[0].arrivedEarly, true);
  assert.equal(r[1].start, 720); // 出勤表より遅い印は使わない
  assert.deepEqual(withArrivals(t, {}), t);
});
