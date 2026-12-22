import { accountBalance, addDays, type FinanceData } from "./finance";
import { inPeriod, type DatePeriod } from "./period";

export type StatementKind = "income" | "expense" | "transfer" | "opening";
export type StatementRow = {
  id: string;
  date: string;
  kind: StatementKind;
  description: string;
  /** Signed amount in cents. Transfers are neutral (0) in the consolidated view. */
  value: number;
  /** Balance right after this movement, in the selected account(s). */
  balance: number;
  accountIds: string[];
  entryId?: string;
  contactId?: string;
  categoryId?: string;
};

const order: Record<StatementKind, number> = {
  opening: 0,
  income: 1,
  transfer: 2,
  expense: 3,
};

/**
 * Bank statement for one account (or all of them) inside a period: every
 * settlement, transfer and initial balance, oldest first, with the running
 * balance after each movement.
 */
export function accountStatement(
  data: FinanceData,
  period: DatePeriod,
  accountId?: string,
) {
  const opening = accountBalance(data, accountId, addDays(period.start, -1));
  const rows: Omit<StatementRow, "balance">[] = [];
  const name = (id: string) =>
    data.accounts.find((a) => a.id === id)?.name ?? "Conta removida";
  for (const a of data.accounts)
    if (
      (!accountId || a.id === accountId) &&
      a.opening &&
      inPeriod(a.openingDate, period)
    )
      rows.push({
        id: `opening:${a.id}`,
        date: a.openingDate,
        kind: "opening",
        description: `Saldo inicial · ${a.name}`,
        value: a.opening,
        accountIds: [a.id],
      });
  for (const e of data.entries)
    for (const p of e.payments)
      if (inPeriod(p.date, period) && (!accountId || p.accountId === accountId))
        rows.push({
          id: p.id,
          date: p.date,
          kind: e.direction,
          description: e.description,
          value: (e.direction === "income" ? 1 : -1) * p.amount,
          accountIds: [p.accountId],
          entryId: e.id,
          contactId: e.contactId || undefined,
          categoryId: e.categoryId,
        });
  for (const t of data.transfers)
    if (
      !t.cancelled &&
      inPeriod(t.date, period) &&
      (!accountId || t.from === accountId || t.to === accountId)
    )
      rows.push({
        id: t.id,
        date: t.date,
        kind: "transfer",
        description: `Transferência · ${name(t.from)} → ${name(t.to)}`,
        value: accountId ? (t.to === accountId ? t.amount : -t.amount) : 0,
        accountIds: [t.from, t.to],
      });
  rows.sort(
    (a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind],
  );
  let balance = opening,
    income = 0,
    expense = 0;
  const statement: StatementRow[] = rows.map((r) => {
    balance += r.value;
    if (r.kind !== "opening") {
      if (r.value > 0) income += r.value;
      else expense -= r.value;
    }
    return { ...r, balance };
  });
  return { rows: statement, opening, closing: balance, income, expense };
}
