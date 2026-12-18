import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blingGetter,
  collectBlingYear,
  planBlingSync,
  type BlingQuery,
} from "../src/lib/bling-api";
import { accountBalance, validateData } from "../src/lib/finance";
import { seedData } from "../src/lib/seed";

const now = "2026-12-18";

/** Fake Bling API: list endpoints answer by filter, details by id. */
function fakeBling() {
  const calls: Array<[string, BlingQuery]> = [];
  const conta = (fields: Record<string, unknown>) => ({ data: fields });
  const bordero = (
    id: number,
    data: string,
    pagamentos: Array<Record<string, unknown>>,
  ) => ({ data: { id, data, portador: { id: 7 }, pagamentos } });
  const caixa = (
    id: string,
    debCred: "C" | "D",
    valor: number,
    data: string,
    origem: { tipo: string; id: number },
    conta = 7,
  ) => ({
    id,
    debCred,
    // The real statement sends debits as negative values.
    valor: debCred === "D" ? -valor : valor,
    data,
    situacao: "R",
    descricao: "Movimento " + id,
    // The real listing brings only the origin id; the type is in the detail.
    origem: { id: origem.id },
    contaFinanceira: { id: conta },
  });
  const responses: Record<string, unknown> = {
    "categorias/receitas-despesas": {
      data: [
        { id: 10, descricao: "Vendas", tipo: 2, idCategoriaPai: 0 },
        { id: 11, descricao: "Vendas online", tipo: 2, idCategoriaPai: 10 },
        { id: 20, descricao: "Fornecedores", tipo: 1, idCategoriaPai: 0 },
        { id: 30, descricao: "Tarifas bancárias", tipo: 1, idCategoriaPai: 0 },
      ],
    },
    "contas-contabeis": {
      data: [
        { id: 7, descricao: "Banco Inter" },
        { id: 8, descricao: "Caixa interno" },
      ],
    },
    "contas/receber/1": conta({
      id: 1,
      situacao: 2,
      valor: 100,
      vencimento: "2026-02-10",
      dataEmissao: "2026-02-01",
      competencia: "2026-02-01",
      numeroDocumento: "NF-1",
      historico: "Pedido 1",
      contato: { id: 100 },
      categoria: { id: 11 },
      portador: { id: 7 },
      borderos: [900],
    }),
    "contas/receber/2": conta({
      id: 2,
      situacao: 1,
      valor: 250.5,
      vencimento: "2026-12-30",
      dataEmissao: "2026-12-01",
      historico: "",
      contato: { id: 100 },
      categoria: { id: 10 },
      portador: { id: 7 },
      borderos: [],
    }),
    "contas/receber/4": conta({
      id: 4,
      situacao: 2,
      valor: 50,
      vencimento: "2026-05-01",
      dataEmissao: "2026-05-01",
      historico: "Pedido 4",
      contato: { id: 100 },
      categoria: { id: 10 },
      portador: { id: 7 },
      borderos: [903],
    }),
    "contas/pagar/50": conta({
      id: 50,
      situacao: 3,
      valor: 300,
      vencimento: "2026-03-05",
      dataEmissao: "2026-03-01",
      historico: "Compra de insumos",
      contato: { id: 200 },
      categoria: { id: 20 },
      portador: { id: 7 },
      borderos: [901],
    }),
    "borderos/900": bordero(900, "2026-02-11", [
      { contato: { id: 100 }, valorPago: 102, juros: 2 },
    ]),
    "borderos/901": bordero(901, "2026-03-05", [
      { contato: { id: 999 }, numeroDocumento: "X", valorPago: 10 },
      { contato: { id: 200 }, valorPago: 120 },
    ]),
    "borderos/903": bordero(903, "2026-05-02", [
      { contato: { id: 100 }, valorPago: 50, tarifa: 3 },
    ]),
    "caixas/c5": {
      data: {
        id: "c5",
        categoria: { id: 30 },
        competencia: "2026-04-10",
        origem: { id: 0, tipo: "caixa" },
      },
    },
    "caixas/c6": {
      data: { id: "c6", transferencia: "S", origem: { id: 0, tipo: "caixa" } },
    },
    "caixas/c7": {
      data: { id: "c7", transferencia: "S", origem: { id: 0, tipo: "caixa" } },
    },
    "contatos/200": {
      data: { id: 200, nome: "Fornecedor B", numeroDocumento: "" },
    },
  };
  const statement = [
    caixa("c1", "C", 102, "2026-02-11", { tipo: "bordero", id: 900 }),
    caixa("c2", "D", 130, "2026-03-05", { tipo: "bordero", id: 901 }),
    caixa("c3", "C", 50, "2026-05-02", { tipo: "bordero", id: 903 }),
    caixa("c4", "D", 3, "2026-05-02", { tipo: "bordero", id: 903 }),
    caixa("c5", "D", 15, "2026-04-10", { tipo: "caixa", id: 0 }),
    caixa("c6", "D", 500, "2026-06-01", { tipo: "caixa", id: 0 }),
    caixa("c7", "C", 500, "2026-06-01", { tipo: "caixa", id: 0 }, 8),
  ];
  const get = async (path: string, query: BlingQuery = {}) => {
    calls.push([path, query]);
    if (path === "caixas") return { data: query.pagina === 1 ? statement : [] };
    if (path === "contas/receber") {
      if (query.tipoFiltroData === "E")
        return {
          data: [
            {
              id: 1,
              situacao: 2,
              contato: {
                id: 100,
                nome: "Cliente A",
                numeroDocumento: "12.345.678/0001-90",
              },
            },
            { id: 3, situacao: 5 },
          ],
        };
      if (query.tipoFiltroData === "V")
        return {
          data: [
            { id: 1, situacao: 2 },
            { id: 2, situacao: 1 },
            { id: 4, situacao: 2 },
          ],
        };
      return { data: [{ id: 4, situacao: 2 }] };
    }
    if (path === "contas/pagar")
      return query.dataVencimentoInicial
        ? { data: [{ id: 50, situacao: 3, contato: { id: 200 } }] }
        : { data: [] };
    if (path in responses) return responses[path];
    throw new Error("Unexpected " + path);
  };
  return { get, calls };
}

function workspace() {
  const data = seedData();
  data.accounts.forEach((account) => (account.openingDate = "2020-01-01"));
  return data;
}

async function collected() {
  const { get, calls } = fakeBling();
  return { snapshot: await collectBlingYear(get, 2026), calls };
}

test("coleta contas por emissão, vencimento e baixa, e o extrato do ano", async () => {
  const { snapshot, calls } = await collected();
  assert.deepEqual(snapshot.contas.map((c) => c.kind + c.id).sort(), [
    "pagar50",
    "receber1",
    "receber2",
    "receber4",
  ]);
  assert.equal(snapshot.ignored.cancelled, 1);
  assert.ok(!calls.some(([path]) => path === "contas/receber/3"));
  assert.equal(
    calls.filter(([path]) => path === "contas/pagar").length,
    3,
    "emissão, vencimento e pagamento",
  );
  const statementCalls = calls.filter(([path]) => path === "caixas");
  assert.equal(statementCalls.length, 2, "para na página vazia");
  assert.equal(statementCalls[0][1].dataInicial, "2026-01-01");
  assert.equal(snapshot.caixas.length, 7);
  // Only movements no conta explains are detailed.
  assert.deepEqual(
    calls
      .map(([path]) => path)
      .filter((path) => path.startsWith("caixas/"))
      .sort(),
    ["caixas/c5", "caixas/c6", "caixas/c7"],
  );
  assert.equal(snapshot.caixas.find((c) => c.id === "c5")!.categoriaId, 30);
  assert.equal(snapshot.contatos[200].nome, "Fornecedor B");
});

test("substitui o ano no Maney e bate com o extrato do Bling", async () => {
  const { snapshot } = await collected();
  const data = workspace();
  const inYear = (d: string) => d >= "2026-01-01" && d <= "2026-12-31";
  const seedInYear = data.entries.filter(
    (e) =>
      inYear(e.competence) ||
      inYear(e.dueDate) ||
      e.payments.some((p) => inYear(p.date)),
  ).length;

  const first = planBlingSync(snapshot, data, undefined, now);
  const inter = first.balances.find((b) => b.name === "Banco Inter")!;
  const plan = planBlingSync(
    snapshot,
    data,
    { categories: {}, accounts: {}, balances: { [inter.key]: 100000 } },
    now,
  );
  assert.deepEqual(plan.errors, []);
  validateData(plan.result);
  assert.equal(plan.removed.entries, seedInYear);
  assert.ok(
    !plan.result.entries.some(
      (e) => !e.importKey?.startsWith("bling-api:") && inYear(e.dueDate),
    ),
    "nada de 2026 fora do Bling",
  );
  assert.ok(
    !plan.result.transfers.some(
      (t) => !t.notes.includes("Movimento") && inYear(t.date),
    ),
  );

  const byKey = (key: string) =>
    plan.result.entries.find((e) => e.importKey === key)!;
  const paid = byKey("bling-api:receber:1");
  assert.equal(paid.amount, 10000, "valor original da conta");
  assert.equal(paid.payments[0].amount, 10000);
  assert.equal(byKey("bling-api:ajuste:900:receber:1:juros").amount, 200);
  assert.equal(byKey("bling-api:receber:2").payments.length, 0);
  assert.equal(byKey("bling-api:receber:2").amount, 25050);
  assert.equal(
    byKey("bling-api:pagar:50").payments[0].amount,
    12000,
    "pagamento do contato certo no borderô",
  );
  assert.equal(byKey("bling-api:ajuste:903:receber:4:tarifa").amount, 300);
  assert.equal(
    byKey("bling-api:ajuste:901:pagar:50:diferenca").amount,
    1000,
    "o pagamento de outro contato no borderô vira diferença",
  );
  assert.equal(byKey("bling-api:caixa:c5").direction, "expense");
  assert.equal(plan.result.transfers.filter((t) => inYear(t.date)).length, 1);

  const sub = plan.result.categories.find((c) => c.name === "Vendas online")!;
  const parent = plan.result.categories.find((c) => c.id === sub.parentId)!;
  assert.equal(parent.name, "Vendas");

  for (const row of plan.reconciliation)
    assert.equal(
      row.maneyIn - row.maneyOut,
      row.blingIn - row.blingOut,
      row.name,
    );
  const interRow = plan.reconciliation.find((r) => r.name === "Banco Inter")!;
  assert.equal(interRow.blingIn, 15200);
  assert.equal(interRow.blingOut, 64800);
  const account = plan.result.accounts.find((a) => a.name === "Banco Inter")!;
  assert.equal(accountBalance(plan.result, account.id, "2025-12-31"), 100000);
  assert.equal(
    accountBalance(plan.result, account.id, "2026-12-31"),
    100000 + 15200 - 64800,
  );
});

test("aceita prévias guardadas com débitos negativos", async () => {
  const { snapshot } = await collected();
  const fresh = planBlingSync(snapshot, workspace(), undefined, now);
  // Snapshots parsed before the sign fix kept Bling's negative debits.
  snapshot.caixas = snapshot.caixas.map((c) => ({
    ...c,
    valor: c.debCred === "D" ? -c.valor : c.valor,
  }));
  const stored = planBlingSync(snapshot, workspace(), undefined, now);
  const totals = (plan: typeof fresh) =>
    plan.reconciliation.map(({ key: _key, ...row }) => row);
  assert.deepEqual(totals(stored), totals(fresh));
  assert.equal(stored.imported.movements, fresh.imported.movements);
});

test("tarifa só vira despesa quando o extrato mostra o desconto", async () => {
  const { snapshot } = await collected();
  snapshot.caixas = snapshot.caixas.filter((c) => c.id !== "c4");
  const plan = planBlingSync(snapshot, workspace(), undefined, now);
  assert.ok(
    !plan.result.entries.some(
      (e) => e.importKey === "bling-api:ajuste:903:receber:4:tarifa",
    ),
  );
});

test("sincronizar de novo mantém os mesmos lançamentos", async () => {
  const { snapshot } = await collected();
  const first = planBlingSync(snapshot, workspace(), undefined, now);
  const again = planBlingSync(snapshot, first.result, undefined, now);
  assert.deepEqual(again.errors, []);
  assert.equal(again.removed.entries, 0);
  assert.equal(again.imported.replaced, again.imported.entries);
  assert.equal(again.created.contacts, 0);
  assert.equal(again.created.categories, 0);
  assert.equal(again.created.accounts, 0);
  const ids = (d: typeof first.result) =>
    d.entries
      .filter((e) => e.importKey?.startsWith("bling-api:"))
      .map((e) => e.id)
      .sort();
  assert.deepEqual(ids(again.result), ids(first.result));
  const balance = (d: typeof first.result) =>
    d.accounts.map((a) => accountBalance(d, a.id, "2026-12-31"));
  assert.deepEqual(balance(again.result), balance(first.result));
});

test("recorrências deixam de gerar lançamentos no ano sincronizado", async () => {
  const { snapshot } = await collected();
  const data = workspace();
  const template = data.entries[0];
  data.recurrences.push({
    ...template,
    id: "rec-test",
    dueDate: "2025-11-15",
    competence: "2025-11-01",
    frequency: "monthly",
    endDate: "",
    paused: false,
  } as (typeof data.recurrences)[number]);
  const plan = planBlingSync(snapshot, data, undefined, now);
  const recurrence = plan.result.recurrences.find((r) => r.id === "rec-test")!;
  assert.equal(recurrence.dueDate, "2027-01-15");
  assert.equal(recurrence.competence, "2027-01-01");
});

test("limita o ritmo e repete após 429", async () => {
  const waits: number[] = [];
  let calls = 0;
  const get = blingGetter({
    interval: 400,
    wait: async (ms) => {
      waits.push(ms);
    },
    fetcher: async (url) => {
      calls++;
      assert.match(
        url,
        /^\/api\/bling\/request\?path=contas%2Fpagar&pagina=1$/,
      );
      return calls === 1
        ? new Response("{}", { status: 429 })
        : Response.json({ data: [] });
    },
  });
  assert.deepEqual(await get("contas/pagar", { pagina: 1 }), { data: [] });
  assert.equal(calls, 2);
  assert.ok(waits.includes(1500));
});
