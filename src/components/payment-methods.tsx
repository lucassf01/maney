"use client";
import { useState, type FormEvent } from "react";
import { Archive, Plus } from "lucide-react";
import { paymentMethods, uid, type PaymentMethod } from "@/lib/finance";
import { useFinance } from "./provider";
import { Field, FormError, Sheet, TabHead } from "./ui";

export function PaymentMethods() {
  const { data, update, busy } = useFinance(),
    [edit, setEdit] = useState<string | null>(null),
    [archived, setArchived] = useState(false);
  const methods = paymentMethods(data).filter((m) => archived || !m.archived);
  const usage = (id: string) =>
    data.entries.filter((e) => e.paymentMethod === id).length;
  async function archive(id: string) {
    await update((d) => {
      const all = paymentMethods(d);
      if (!all.some((m) => m.id !== id && !m.archived))
        throw new Error("Mantenha pelo menos uma forma de pagamento ativa.");
      return {
        ...d,
        paymentMethods: all.map((m) =>
          m.id === id ? { ...m, archived: !m.archived } : m,
        ),
      };
    }, "Cadastro atualizado.");
  }
  return (
    <>
      <TabHead title="Formas de pagamento">
        <button className="button primary" onClick={() => setEdit("new")}>
          <Plus size={15} />
          Nova forma de pagamento
        </button>
      </TabHead>
      <section className="panel">
        <div className="table-toolbar">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={archived}
              onChange={(e) => setArchived(e.target.checked)}
            />
            Mostrar arquivados
          </label>
        </div>
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Lançamentos</th>
                <th>Situação</th>
                <th className="number">Ações</th>
              </tr>
            </thead>
            <tbody>
              {methods.map((m) => (
                <tr key={m.id}>
                  <td>
                    <button className="row-title" onClick={() => setEdit(m.id)}>
                      {m.name}
                    </button>
                  </td>
                  <td className="muted">{usage(m.id)}</td>
                  <td>
                    <span
                      className={`badge ${m.archived ? "neutral" : "success"}`}
                    >
                      {m.archived ? "Arquivado" : "Ativo"}
                    </span>
                  </td>
                  <td>
                    <div className="row-actions">
                      <button
                        className="button small"
                        onClick={() => setEdit(m.id)}
                      >
                        Editar
                      </button>
                      <button
                        className="icon-button"
                        disabled={busy}
                        aria-label={`${m.archived ? "Reativar" : "Arquivar"} ${m.name}`}
                        title={m.archived ? "Reativar" : "Arquivar"}
                        onClick={() => archive(m.id)}
                      >
                        <Archive size={15} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="table-footer">
          <span>{methods.length} cadastro(s)</span>
          <span>Arquivar preserva o histórico financeiro.</span>
        </div>
      </section>
      {edit && (
        <MethodEditor key={edit} id={edit} onClose={() => setEdit(null)} />
      )}
    </>
  );
}

function MethodEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, update, busy } = useFinance(),
    [error, setError] = useState("");
  const method = paymentMethods(data).find((m) => m.id === id);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(
      new FormData(event.currentTarget).get("name") ?? "",
    ).trim();
    if (!name) return setError("Preencha o nome.");
    if (
      paymentMethods(data).some(
        (m) =>
          m.id !== id &&
          m.name.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"),
      )
    )
      return setError(
        "Já existe uma forma de pagamento com esse nome, ativa ou arquivada.",
      );
    setError("");
    const saved: PaymentMethod = { ...method, id: method?.id ?? uid(), name };
    if (
      await update((d) => {
        const all = paymentMethods(d);
        return {
          ...d,
          paymentMethods: method
            ? all.map((m) => (m.id === id ? saved : m))
            : [...all, saved],
        };
      }, "Cadastro salvo.")
    )
      onClose();
  }
  return (
    <Sheet
      title={`${method ? "Editar" : "Nova"} forma de pagamento`}
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field
            label="Nome"
            full
            hint={
              id === "credit_card"
                ? "Lançamentos com esta forma mostram o ícone de cartão nas listas, mesmo se você mudar o nome."
                : method
                  ? "O novo nome aparece também nos lançamentos já registrados."
                  : undefined
            }
          >
            <input
              name="name"
              required
              autoFocus
              maxLength={60}
              defaultValue={method?.name}
              placeholder="Ex.: Transferência bancária"
            />
          </Field>
        </div>
        <FormError text={error} />
        <div className="form-footer">
          <button type="button" className="button" onClick={onClose}>
            Cancelar
          </button>
          <button className="button primary" disabled={busy}>
            Salvar cadastro
          </button>
        </div>
      </form>
    </Sheet>
  );
}
