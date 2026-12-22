import { test } from "node:test";
import assert from "node:assert/strict";
import { accountBalance, type FinanceData } from "../src/lib/finance";
import { accountStatement } from "../src/lib/statement";
import { seedData } from "../src/lib/seed";

function sample(): FinanceData {
  const data = seedData();
  const [a, b] = data.accounts;
  const income = data.entries.find((e) => e.direction === "income")!;
  const expense = data.entries.find((e) => e.direction === "expense")!;
  return {
    ...data,
    accounts: [
      { ...a, opening: 100000, openingDate: "2025-01-01" },
      { ...b, opening: 5000, openingDate: "2025-03-10" },
    ],
    entries: [
      {
        ...income,
        id: "in",
        amount: 50000,
        cancelled: false,
        payments: [
          { id: "p1", amount: 30000, date: "2025-03-05", accountId: a.id },
          { id: "p2", amount: 20000, date: "2025-02-20", accountId: a.id },
        ],
      },
      {
        ...expense,
        id: "out",
        amount: 12000,
        cancelled: false,
        payments: [
          { id: "p3", amount: 12000, date: "2025-03-15", accountId: b.id },
        ],
      },
    ],
    transfers: [
      {
        id: "t",
        from: a.id,
        to: b.id,
        amount: 10000,
        date: "2025-03-12",
        notes: "",
      },
    ],
    recurrences: [],
  };
}
const march = { start: "2025-03-01", end: "2025-03-31" };

test("Extrato de uma conta parte do saldo anterior e inclui transferências", () => {
  const data = sample(),
    a = data.accounts[0].id;
  const s = accountStatement(data, march, a);
  assert.equal(s.opening, 120000);
  assert.deepEqual(
    s.rows.map((r) => [r.id, r.value, r.balance]),
    [
      ["p1", 30000, 150000],
      ["t", -10000, 140000],
    ],
  );
  assert.equal(s.income, 30000);
  assert.equal(s.expense, 10000);
  assert.equal(s.closing, accountBalance(data, a, march.end));
});

test("Extrato consolidado mostra saldo inicial novo e neutraliza transferências", () => {
  const data = sample();
  const s = accountStatement(data, march);
  assert.deepEqual(
    s.rows.map((r) => [r.kind, r.value]),
    [
      ["income", 30000],
      ["opening", 5000],
      ["transfer", 0],
      ["expense", -12000],
    ],
  );
  assert.equal(s.income, 30000);
  assert.equal(s.expense, 12000);
  assert.equal(s.closing, accountBalance(data, undefined, march.end));
  assert.equal(
    s.closing,
    accountBalance(data, data.accounts[0].id, march.end) +
      accountBalance(data, data.accounts[1].id, march.end),
  );
});
