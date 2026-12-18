"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownToLine,
  CircleAlert,
  CloudDownload,
  Link2,
  Link2Off,
  RefreshCw,
  Square,
} from "lucide-react";
import { categoryOptions, money, parseMoney } from "@/lib/finance";
import {
  BlingAuthError,
  blingGetter,
  collectBlingYear,
  createNew,
  emptyChoices,
  planBlingSync,
  type BlingChoices,
  type BlingProgress,
  type BlingSnapshot,
} from "@/lib/bling-api";
import { backup } from "@/lib/storage";
import { useFinance } from "./provider";
import { Field, FormError } from "./ui";

type Connection = { configured: boolean; connected: boolean } | null;

const storageKey = "maney-bling-snapshot";
const currentYear = new Date().getFullYear();

function storedSnapshot(): BlingSnapshot | null {
  try {
    const raw = sessionStorage.getItem(storageKey);
    const saved = raw ? (JSON.parse(raw) as BlingSnapshot) : null;
    // Snapshots from older versions lack the bank statements.
    return saved && Array.isArray(saved.caixas) ? saved : null;
  } catch {
    return null;
  }
}

const callbackMessages: Record<string, [string, boolean]> = {
  conectado: ["Bling conectado.", false],
  negado: ["A autorização no Bling foi cancelada.", true],
  erro: ["Não foi possível conectar ao Bling. Tente novamente.", true],
  "nao-configurado": [
    "Configure BLING_CLIENT_ID e BLING_CLIENT_SECRET no servidor.",
    true,
  ],
};

const plural = (count: number, one: string, many: string) =>
  count + " " + (count === 1 ? one : many);

export function BlingApiImport() {
  const { data, update, busy, notify } = useFinance();
  const [connection, setConnection] = useState<Connection>(null);
  const [year, setYear] = useState(currentYear);
  const [progress, setProgress] = useState<BlingProgress | null>(null);
  const [snapshot, setSnapshot] = useState<BlingSnapshot | null>(null);
  const [choices, setChoices] = useState<BlingChoices>(emptyChoices);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    const url = new URL(location.href);
    const result = url.searchParams.get("bling");
    if (result) {
      const [message, isError] = callbackMessages[result] ?? [
        "Retorno do Bling desconhecido.",
        true,
      ];
      notify(message, isError);
      url.searchParams.delete("bling");
      history.replaceState(null, "", url);
    }
    const saved = storedSnapshot();
    if (saved) {
      setSnapshot(saved);
      setYear(saved.year);
    }
    void refreshConnection();
    return () => abort.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshConnection() {
    try {
      const response = await fetch("/api/bling/session", {
        headers: { "X-Maney-Workspace": "1" },
        cache: "no-store",
      });
      setConnection(
        response.ok
          ? await response.json()
          : { configured: false, connected: false },
      );
    } catch {
      setConnection({ configured: false, connected: false });
    }
  }

  async function disconnect() {
    await fetch("/api/bling/session", {
      method: "DELETE",
      headers: { "X-Maney-Workspace": "1" },
    });
    await refreshConnection();
    notify("Bling desconectado.");
  }

  async function collect() {
    setError("");
    setSnapshot(null);
    setChoices(emptyChoices);
    sessionStorage.removeItem(storageKey);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const result = await collectBlingYear(
        blingGetter({ signal: controller.signal }),
        year,
        setProgress,
      );
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(result));
      } catch {
        // Too large for this browser session; keep it in memory only.
      }
      setSnapshot(result);
    } catch (failure) {
      if (failure instanceof BlingAuthError) await refreshConnection();
      setError((failure as Error).message);
    } finally {
      abort.current = null;
      setProgress(null);
    }
  }

  function discard() {
    setSnapshot(null);
    setChoices(emptyChoices);
    setError("");
    sessionStorage.removeItem(storageKey);
  }

  const plan = useMemo(
    () => (snapshot ? planBlingSync(snapshot, data, choices) : null),
    [snapshot, data, choices],
  );

  const choose =
    (field: "categories" | "accounts", key: string) =>
    (event: React.ChangeEvent<HTMLSelectElement>) =>
      setChoices((current) => ({
        ...current,
        [field]: { ...current[field], [key]: event.target.value },
      }));

  return (
    <section className="panel settings-panel">
      <div className="panel-heading section-heading">
        <div>
          <h2>Bling · sincronização pela API</h2>
        </div>
        {connection?.connected && (
          <span className="badge success">Conectado</span>
        )}
      </div>
      <div className="settings-fields">
        <p className="muted">
          Deixa o ano escolhido igual ao Bling: contas a pagar e a receber
          emitidas, vencidas ou baixadas no ano, com cada baixa, juros,
          descontos e tarifas, mais os lançamentos avulsos e as transferências
          do extrato de caixa e bancos. Os lançamentos e transferências desse
          ano que já estão no Maney são substituídos.
        </p>

        {connection === null && (
          <div className="skeleton" style={{ height: 6 }} />
        )}

        {connection && !connection.configured && (
          <div className="bling-warning">
            <CircleAlert size={16} />
            <span>
              Cadastre um aplicativo privado na Área do Integrador do Bling com
              o link de redirecionamento{" "}
              <strong>{location.origin}/api/bling/callback</strong> e os escopos
              de contas a pagar, contas a receber, borderôs, caixas e bancos,
              categorias, contas financeiras e contatos. Depois defina
              BLING_CLIENT_ID e BLING_CLIENT_SECRET nas variáveis de ambiente do
              servidor.
            </span>
          </div>
        )}

        {connection?.configured && !connection.connected && (
          <div className="inline-actions">
            <a className="button primary" href="/api/bling/connect">
              <Link2 size={15} />
              Conectar ao Bling
            </a>
          </div>
        )}

        {connection?.connected && !progress && !snapshot && (
          <div className="inline-actions">
            <Field label="Ano">
              <select
                value={year}
                onChange={(event) => setYear(Number(event.target.value))}
              >
                {[currentYear, currentYear - 1, currentYear - 2].map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </Field>
            <button className="button primary" onClick={collect}>
              <CloudDownload size={15} />
              Buscar dados de {year} no Bling
            </button>
            <button className="text-button" onClick={disconnect}>
              <Link2Off size={15} />
              Desconectar
            </button>
          </div>
        )}

        {progress && (
          <div className="bling-progress" aria-live="polite">
            <div className="bling-progress-label">
              <strong>{progress.step}</strong>
              <span>
                {progress.total > 1
                  ? Math.min(progress.done + 1, progress.total) +
                    " de " +
                    progress.total
                  : ""}
              </span>
            </div>
            <div className="bling-progress-track">
              <div
                style={{
                  width:
                    (progress.total
                      ? Math.round((progress.done / progress.total) * 100)
                      : 0) + "%",
                }}
              />
            </div>
            <p className="muted">
              O Bling aceita até 3 consultas por segundo; mantenha esta página
              aberta até o fim.
            </p>
            <div className="inline-actions">
              <button className="button" onClick={() => abort.current?.abort()}>
                <Square size={13} />
                Interromper
              </button>
            </div>
          </div>
        )}

        {snapshot && plan && (
          <>
            <div className="import-file">
              <CloudDownload size={18} />
              <strong>Bling · {snapshot.year}</strong>
              <span>
                {plural(plan.totals.receivable.count, "conta", "contas")} a
                receber · {plural(plan.totals.payable.count, "conta", "contas")}{" "}
                a pagar · {snapshot.caixas.length} movimentos no extrato
              </span>
            </div>

            <div className="bling-summary">
              <div>
                <span>A receber</span>
                <strong>{money(plan.totals.receivable.amount)}</strong>
                <small>
                  {plan.totals.receivable.open} em aberto ·{" "}
                  {money(plan.totals.receivable.openAmount)}
                </small>
              </div>
              <div>
                <span>A pagar</span>
                <strong>{money(plan.totals.payable.amount)}</strong>
                <small>
                  {plan.totals.payable.open} em aberto ·{" "}
                  {money(plan.totals.payable.openAmount)}
                </small>
              </div>
              <div>
                <span>Também entram</span>
                <strong>
                  {plan.imported.adjustments + plan.imported.movements}{" "}
                  lançamento(s)
                </strong>
                <small>
                  {plan.imported.adjustments} de juros, descontos e tarifas ·{" "}
                  {plan.imported.movements} avulsos · {plan.imported.transfers}{" "}
                  transferência(s)
                </small>
              </div>
            </div>

            <div className="bling-warning">
              <CircleAlert size={16} />
              <span>
                Serão apagados do Maney{" "}
                <strong>
                  {plural(plan.removed.entries, "lançamento", "lançamentos")} e{" "}
                  {plural(
                    plan.removed.transfers,
                    "transferência",
                    "transferências",
                  )}
                </strong>{" "}
                de {snapshot.year} que não existem no Bling
                {plan.imported.replaced
                  ? ", e " +
                    plural(
                      plan.imported.replaced,
                      "lançamento já sincronizado será atualizado",
                      "lançamentos já sincronizados serão atualizados",
                    )
                  : ""}
                .
                {plan.removed.recurrences
                  ? " " +
                    plural(
                      plan.removed.recurrences,
                      "recorrência passa",
                      "recorrências passam",
                    ) +
                    " a gerar lançamentos só depois de " +
                    snapshot.year +
                    "."
                  : ""}{" "}
                {[
                  plan.created.contacts &&
                    plural(plan.created.contacts, "contato", "contatos"),
                  plan.created.categories &&
                    plural(plan.created.categories, "categoria", "categorias"),
                  plan.created.accounts &&
                    plural(plan.created.accounts, "conta", "contas"),
                ]
                  .filter(Boolean)
                  .join(", ")}
                {plan.created.contacts ||
                plan.created.categories ||
                plan.created.accounts
                  ? " serão criados."
                  : ""}
              </span>
            </div>

            {(["income", "expense"] as const).map((direction) => {
              const items = plan.sources.categories.filter(
                (s) => s.direction === direction,
              );
              if (!items.length) return null;
              return (
                <div className="bling-mapping-section" key={direction}>
                  <div className="bling-mapping-heading">
                    <h3>
                      Categorias de{" "}
                      {direction === "income" ? "receita" : "despesa"}
                    </h3>
                    <span>Novas categorias seguem a estrutura do Bling</span>
                  </div>
                  <div className="mapping-grid">
                    {items.map((source) => (
                      <Field
                        key={source.key}
                        label={source.name + " (" + source.count + ")"}
                      >
                        <select
                          value={source.target}
                          onChange={choose("categories", source.key)}
                        >
                          <option value={createNew}>
                            Criar “{source.name}”
                          </option>
                          {categoryOptions(
                            data.categories,
                            (c) => c.direction === direction && !c.archived,
                          ).map((category) => (
                            <option key={category.id} value={category.id}>
                              {category.label}
                            </option>
                          ))}
                        </select>
                      </Field>
                    ))}
                  </div>
                </div>
              );
            })}

            <div className="bling-mapping-section">
              <div className="bling-mapping-heading">
                <h3>Contas financeiras</h3>
                <span>Onde cada baixa e movimento será registrado</span>
              </div>
              <div className="mapping-grid">
                {plan.sources.accounts.map((source) => (
                  <Field key={source.key} label={source.name}>
                    <select
                      value={source.target}
                      onChange={choose("accounts", source.key)}
                    >
                      <option value={createNew}>Criar “{source.name}”</option>
                      {data.accounts
                        .filter((account) => !account.archived)
                        .map((account) => (
                          <option key={account.id} value={account.id}>
                            {account.name}
                          </option>
                        ))}
                    </select>
                  </Field>
                ))}
              </div>
            </div>

            <div className="bling-mapping-section">
              <div className="bling-mapping-heading">
                <h3>Saldo em 31/12/{snapshot.year - 1}</h3>
                <span>
                  Copie do extrato de cada conta no Bling; o saldo inicial do
                  Maney é ajustado para chegar nele
                </span>
              </div>
              <div className="mapping-grid">
                {plan.balances.map((target) => (
                  <Field key={target.key} label={target.name}>
                    <input
                      inputMode="decimal"
                      defaultValue={(target.balance / 100).toLocaleString(
                        "pt-BR",
                        { minimumFractionDigits: 2 },
                      )}
                      onBlur={(event) => {
                        const value = parseMoney(event.target.value);
                        if (!Number.isFinite(value)) return;
                        setChoices((current) => ({
                          ...current,
                          balances: {
                            ...current.balances,
                            [target.key]: value,
                          },
                        }));
                      }}
                    />
                  </Field>
                ))}
              </div>
            </div>

            <div className="bling-mapping-section">
              <div className="bling-mapping-heading">
                <h3>Conferência de {snapshot.year}</h3>
                <span>Extrato do Bling × resultado no Maney</span>
              </div>
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Conta</th>
                      <th className="number">Entradas Bling</th>
                      <th className="number">Saídas Bling</th>
                      <th className="number">Entradas Maney</th>
                      <th className="number">Saídas Maney</th>
                      <th className="number">Saldo final</th>
                      <th className="number">Diferença</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.reconciliation.map((row) => {
                      const gap =
                        row.maneyIn -
                        row.maneyOut -
                        (row.blingIn - row.blingOut);
                      return (
                        <tr key={row.key}>
                          <td>{row.name}</td>
                          <td className="number">{money(row.blingIn)}</td>
                          <td className="number">{money(row.blingOut)}</td>
                          <td className="number">{money(row.maneyIn)}</td>
                          <td className="number">{money(row.maneyOut)}</td>
                          <td className="number">
                            {money(row.opening + row.maneyIn - row.maneyOut)}
                          </td>
                          <td className={"number" + (gap ? " bling-gap" : "")}>
                            {gap ? money(gap) : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {plan.warnings.slice(0, 20).map((warning) => (
              <div className="bling-warning" key={warning}>
                <CircleAlert size={16} />
                <span>{warning}</span>
              </div>
            ))}
            {plan.warnings.length > 20 && (
              <p className="muted">
                Mais {plan.warnings.length - 20} aviso(s).
              </p>
            )}
            {plan.errors.length > 0 && (
              <div className="import-errors" role="alert">
                <strong>Resolva antes de sincronizar.</strong>
                <ul>
                  {plan.errors.slice(0, 15).map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
                {plan.errors.length > 15 && (
                  <p>Mais {plan.errors.length - 15} problema(s).</p>
                )}
              </div>
            )}
            <div className="inline-actions">
              <button className="button" onClick={discard}>
                Descartar
              </button>
              <button className="button" onClick={collect}>
                <RefreshCw size={15} />
                Buscar de novo
              </button>
              <button className="button" onClick={() => backup(data)}>
                <ArrowDownToLine size={15} />
                Baixar backup antes
              </button>
              <button
                className="button primary"
                disabled={busy || !!plan.errors.length}
                onClick={async () => {
                  const done = await update((current) => {
                    const fresh = planBlingSync(snapshot, current, choices);
                    if (fresh.errors.length)
                      throw new Error("Revise a sincronização com o Bling.");
                    return fresh.result;
                  }, "Sincronização com o Bling concluída.");
                  if (done) discard();
                }}
              >
                Sincronizar {snapshot.year} com o Bling
              </button>
            </div>
          </>
        )}
        <FormError text={error} />
      </div>
    </section>
  );
}
