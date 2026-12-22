"use client";
import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownToLine,
  ChevronLeft,
  ChevronRight,
  Search,
} from "lucide-react";
import {
  accountBalance,
  categoryFamily,
  categoryLabel,
  categoryOptions,
  dateLabel,
  money,
} from "@/lib/finance";
import { accountStatement, type StatementRow } from "@/lib/statement";
import { exportCsv } from "@/lib/csv";
import { useFinance } from "./provider";
import { Empty, Metric, MonthPicker, PageHead } from "./ui";
import { EntryDrawer } from "./entry-drawer";

const PAGE_SIZE = 20;
const kindLabel: Record<StatementRow["kind"], string> = {
  income: "Recebimento",
  expense: "Pagamento",
  transfer: "Transferência",
  opening: "Saldo inicial",
};
const signed = (value: number) =>
  value > 0 ? `+${money(value)}` : value < 0 ? money(value) : "Neutra";

export function CashAccounts() {
  const { data, period, customPeriod } = useFinance();
  const [account, setAccount] = useState(""),
    [type, setType] = useState<"all" | "in" | "out">("all"),
    [category, setCategory] = useState(""),
    [search, setSearch] = useState(""),
    [page, setPage] = useState(0),
    [entryId, setEntryId] = useState<string | null>(null);
  useEffect(() => setPage(0), [period.start, period.end]);
  const reset = (fn: () => void) => {
    fn();
    setPage(0);
  };
  const accountName = (id: string) =>
    data.accounts.find((a) => a.id === id)?.name ?? "Conta removida";
  const contactName = (id?: string) =>
    id ? data.contacts.find((c) => c.id === id)?.name : undefined;
  const statement = useMemo(
    () => accountStatement(data, period, account || undefined),
    [data, period, account],
  );
  const categoryIds = categoryFamily(data.categories, category);
  const query = search.trim().toLocaleLowerCase("pt-BR");
  // Newest first; the running balance still reflects chronological order.
  const visible = statement.rows
    .filter(
      (r) =>
        (type === "all" ||
          (type === "in"
            ? r.value > 0 && r.kind !== "opening"
            : r.value < 0)) &&
        (!category || (r.categoryId && categoryIds.has(r.categoryId))) &&
        (!query ||
          `${r.description} ${contactName(r.contactId) ?? ""}`
            .toLocaleLowerCase("pt-BR")
            .includes(query)),
    )
    .reverse();
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE)),
    safePage = Math.min(page, totalPages - 1),
    rows = visible.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const visibleIn = visible
      .filter((r) => r.kind !== "opening" && r.value > 0)
      .reduce((s, r) => s + r.value, 0),
    visibleOut = visible
      .filter((r) => r.value < 0)
      .reduce((s, r) => s - r.value, 0);
  const filtered = type !== "all" || !!category || !!query;
  const scope = account ? accountName(account) : "Todas as contas";
  const periodWord = customPeriod ? "no período" : "no mês";
  return (
    <>
      <PageHead title="Caixas e bancos">
        <MonthPicker />
        <select
          aria-label="Conta financeira"
          value={account}
          onChange={(e) => reset(() => setAccount(e.target.value))}
        >
          <option value="">Todas as contas</option>
          {data.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.archived ? " (arquivada)" : ""}
            </option>
          ))}
        </select>
      </PageHead>
      <div className="metrics">
        <Metric
          label="Saldo atual"
          value={money(accountBalance(data, account || undefined))}
          detail={`${scope} · Hoje`}
        />
        <Metric
          label={`Entradas ${periodWord}`}
          value={money(statement.income)}
          detail={
            account
              ? "Recebimentos e transferências recebidas"
              : "Recebimentos realizados"
          }
          action={() => reset(() => setType("in"))}
        />
        <Metric
          label={`Saídas ${periodWord}`}
          value={money(statement.expense)}
          detail={
            account
              ? "Pagamentos e transferências enviadas"
              : "Pagamentos realizados"
          }
          action={() => reset(() => setType("out"))}
        />
        <Metric
          label="Saldo no fim do período"
          value={money(statement.closing)}
          detail={`Saldo anterior: ${money(statement.opening)}`}
          tone={statement.closing < 0 ? "red" : undefined}
        />
      </div>
      <section className="panel ledger-panel">
        <div className="table-toolbar">
          <div className="search-field">
            <Search size={16} />
            <input
              aria-label="Buscar no extrato"
              placeholder="Buscar por cliente ou descrição…"
              value={search}
              onChange={(e) => reset(() => setSearch(e.target.value))}
            />
          </div>
          <div className="toolbar-actions">
            <select
              aria-label="Filtrar entradas e saídas"
              value={type}
              onChange={(e) => {
                const next = e.target.value as typeof type;
                const direction = data.categories.find(
                  (c) => c.id === category,
                )?.direction;
                reset(() => {
                  setType(next);
                  if (
                    (next === "in" && direction === "expense") ||
                    (next === "out" && direction === "income")
                  )
                    setCategory("");
                });
              }}
            >
              <option value="all">Entradas e saídas</option>
              <option value="in">Somente entradas</option>
              <option value="out">Somente saídas</option>
            </select>
            <select
              aria-label="Filtrar categoria"
              value={category}
              onChange={(e) => reset(() => setCategory(e.target.value))}
            >
              <option value="">Todas as categorias</option>
              {categoryOptions(
                data.categories,
                (c) =>
                  type === "all" ||
                  c.direction === (type === "in" ? "income" : "expense"),
              ).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
            {filtered && (
              <button
                className="text-button"
                onClick={() =>
                  reset(() => {
                    setType("all");
                    setCategory("");
                    setSearch("");
                  })
                }
              >
                Limpar filtros
              </button>
            )}
            <button
              className="icon-button bordered"
              title="Exportar extrato filtrado"
              aria-label="Exportar extrato filtrado"
              onClick={() =>
                exportCsv("maney-extrato.csv", [
                  [
                    "Data",
                    "Descrição",
                    "Contato",
                    "Categoria",
                    "Conta",
                    "Tipo",
                    "Valor",
                    "Saldo",
                  ],
                  ...visible.map((r) => [
                    r.date,
                    r.description,
                    contactName(r.contactId) ?? "",
                    (r.categoryId &&
                      categoryLabel(data.categories, r.categoryId)) ||
                      "",
                    r.accountIds.map(accountName).join(" → "),
                    kindLabel[r.kind],
                    (r.value / 100).toFixed(2).replace(".", ","),
                    (r.balance / 100).toFixed(2).replace(".", ","),
                  ]),
                ])
              }
            >
              <ArrowDownToLine size={16} />
            </button>
          </div>
        </div>
        {rows.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Descrição</th>
                  <th>Categoria</th>
                  {!account && <th>Conta</th>}
                  <th className="number">Valor</th>
                  <th className="number">Saldo</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>{dateLabel(r.date)}</td>
                    <td>
                      <div className="entry-title">
                        {r.entryId ? (
                          <button
                            className="row-title"
                            onClick={() => setEntryId(r.entryId!)}
                          >
                            {r.description}
                          </button>
                        ) : (
                          <span>{r.description}</span>
                        )}
                      </div>
                      <span className="cell-sub">
                        <span
                          className={r.kind === "income" ? "text-green" : ""}
                        >
                          {kindLabel[r.kind]}
                        </span>
                        {contactName(r.contactId) &&
                          ` · ${contactName(r.contactId)}`}
                      </span>
                    </td>
                    <td className="category-cell">
                      {(r.categoryId &&
                        categoryLabel(data.categories, r.categoryId)) ||
                        "—"}
                    </td>
                    {!account && (
                      <td className="muted">
                        {r.kind === "transfer"
                          ? "Entre contas próprias"
                          : accountName(r.accountIds[0])}
                      </td>
                    )}
                    <td
                      className={`number amount ${r.value > 0 ? "text-green" : ""}`}
                    >
                      {signed(r.value)}
                    </td>
                    <td className="number muted">{money(r.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty
            title={
              filtered
                ? "Nenhuma movimentação encontrada"
                : "Sem movimentações neste período"
            }
            text={
              filtered
                ? "Ajuste a busca ou os filtros para ver outras movimentações."
                : "Pagamentos, recebimentos e transferências registrados aparecerão aqui."
            }
          />
        )}
        <div className="table-footer">
          <span>
            {visible.length} movimentação(ões) · Entradas {money(visibleIn)} ·
            Saídas {money(visibleOut)}
          </span>
          <div>
            <span>
              {safePage + 1} de {totalPages}
            </span>
            <button
              className="icon-button"
              aria-label="Página anterior"
              disabled={!safePage}
              onClick={() => setPage(safePage - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              className="icon-button"
              aria-label="Próxima página"
              disabled={safePage + 1 >= totalPages}
              onClick={() => setPage(safePage + 1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
        <div className="panel-footnote">
          Saldo após cada movimentação, considerando todas as movimentações da
          {account ? " conta" : "s contas"}, mesmo com filtros aplicados.
          {!account &&
            " Transferências entre contas próprias não alteram o saldo consolidado."}
        </div>
      </section>
      {entryId && <EntryDrawer id={entryId} onClose={() => setEntryId(null)} />}
    </>
  );
}
