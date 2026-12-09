import test from "node:test";
import assert from "node:assert/strict";
import { parsePromo, addPromo } from "./promo-today.mjs";

test("本日限定の割引の印を読む（上限 4,000円）", () => {
  assert.deepEqual(parsePromo("2026-12-10|4000"), { date: "2026-12-10", amount: 4000 });
  assert.equal(parsePromo("2026-12-10|5000"), null);
  assert.equal(parsePromo("2026-12-10|0"), null);
  assert.equal(parsePromo(""), null);
  assert.equal(parsePromo("2026-12-10|4000円"), null);
});

test("割引の元データに本日限定を足す（同じ日は足さない）", () => {
  const offers = { items: [{ id: "honjitsu1209", since: "2026-12-09", until: "2026-12-09" }, { id: "shinki" }] };
  const a = addPromo(offers, { date: "2026-12-12", amount: 4000 });
  const it = a.items.find((o) => o.id === "honjitsu1212");
  assert.equal(it.amount, 4000);
  assert.equal(it.since, "2026-12-12");
  assert.equal(it.until, "2026-12-12");
  assert.match(it.note, /12月12日（土）/);
  assert.equal(a.items[a.items.length - 1].id, "shinki");
  assert.equal(a.items.indexOf(it), 1);
  assert.equal(addPromo(offers, { date: "2026-12-09", amount: 4000 }).items.length, 2);
});
