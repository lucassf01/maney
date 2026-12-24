import { test } from "node:test";
import assert from "node:assert/strict";
import {
  accountBalance,
  addMonths,
  cashMonth,
  changedValues,
  editRecurringEntries,
  categoryFamily,
  categoryLabel,
  categoryOptions,
  dre,
  generateRecurrences,
  makeInstallments,
  nextMonthDays,
  paymentMethodName,
  projectCash,
  pending,
  isRecurrenceLastMonth,
  recurrenceEndDateFromRepetitions,
  recurrenceLastOccurrence,
  renewRecurrence,
  reversePayment,
  settle,
  settleEntries,
  today,
  validateData,
  type Entry,
  type FinanceData,
} from "../src/lib/finance";
import { seedData } from "../src/lib/seed";
import { parseCsv, previewImport } from "../src/lib/csv";

function fixture(): { data: FinanceData; entry: Entry } {
  const data = seedData();
  data.entries = [];
  data.recurrences = [];
  data.transfers = [];
  data.accounts = [
    {
      id: "nubank",
      name: "Nubank PJ",
      bank: "",
      opening: 100000,
      openingDate: "2020-01-01",
    },
    {
      id: "inter",
      name: "Inter Empresas",
      bank: "",
      opening: 0,
      openingDate: "2020-01-01",
    },
  ];
  const entry: Entry = {
    id: "test",
    direction: "income",
    description: "Projeto de software",
    amount: 100000,
    competence: "2025-01-01",
    dueDate: "2025-02-10",
    categoryId: "dev",
    contactId: "c2",
    service: "Desenvolvimento",
    project: "",
    accountId: "nubank",
    notes: "",
    payments: [],
    history: [],
    attachments: [],
  };
  data.entries = [entry];
  return { data, entry };
}
test("Receita entra na competência mesmo sem pagamento; caixa só muda na data da baixa", () => {
  const { data, entry } = fixture();
  assert.equal(dre(data, "2025-01").net, 100000);
  assert.equal(cashMonth(data, "2025-01").income, 0);
  data.entries = [settle(entry, 100000, "2025-02-10", "nubank")];
  assert.equal(dre(data, "2025-02").net, 0);
  assert.equal(cashMonth(data, "2025-02").income, 100000);
  assert.equal(accountBalance(data, "nubank", "2025-02-09"), 100000);
  assert.equal(accountBalance(data, "nubank", "2025-02-10"), 200000);
});
test("Baixas parciais e estorno preservam saldo e resultado, impedindo excesso", () => {
  const { data, entry } = fixture();
  const partial = settle(entry, 30000, "2025-02-01", "inter");
  assert.equal(pending(partial), 70000);
  assert.throws(() => settle(partial, 70001, "2025-02-01", "nubank"));
  const reversed = reversePayment(partial, partial.payments[0].id);
  assert.equal(pending(reversed), 100000);
  data.entries = [reversed];
  assert.equal(accountBalance(data, "inter"), 0);
  assert.equal(dre(data, "2025-01").net, 100000);
});
test("Parcelamento conserva cada centavo e a competência original", () => {
  const { entry } = fixture();
  const installments = makeInstallments(
    { ...entry, amount: 10000, dueDate: "2025-01-31" },
    3,
  );
  assert.deepEqual(
    installments.map((e) => e.amount),
    [3334, 3333, 3333],
  );
  assert.deepEqual(
    installments.map((e) => e.dueDate),
    ["2025-01-31", "2025-02-28", "2025-03-31"],
  );
  assert.ok(installments.every((e) => e.competence === "2025-01-01"));
});
test("Transferência movimenta as duas contas sem gerar receita, despesa ou alterar o consolidado", () => {
  const { data } = fixture();
  data.entries = [];
  data.transfers = [
    {
      id: "t",
      from: "nubank",
      to: "inter",
      amount: 30000,
      date: "2025-01-10",
      notes: "",
    },
  ];
  assert.equal(accountBalance(data, "nubank"), 70000);
  assert.equal(accountBalance(data, "inter"), 30000);
  assert.equal(accountBalance(data), 100000);
  assert.equal(dre(data, "2025-01").net, 0);
  assert.deepEqual(cashMonth(data, "2025-01"), { income: 0, expense: 0 });
});
test("Aporte e distribuição de lucros movimentam caixa, mas ficam fora da DRE", () => {
  const { data, entry } = fixture();
  data.entries = [
    {
      ...entry,
      categoryId: "capital",
      payments: [
        { id: "p", amount: 100000, date: "2025-01-15", accountId: "nubank" },
      ],
    },
  ];
  assert.equal(dre(data, "2025-01").net, 0);
  assert.equal(cashMonth(data, "2025-01").income, 100000);
});
test("Recorrência mantém o dia de referência e não duplica ocorrências ao recarregar", () => {
  const { data, entry } = fixture();
  data.entries = [];
  data.recurrences = [
    {
      ...entry,
      id: "r",
      dueDate: "2025-01-31",
      competence: "2025-01-01",
      frequency: "monthly",
      endDate: "2025-03-31",
      paused: false,
    },
  ];
  const generated = generateRecurrences(data, "2025-04-30");
  assert.equal(generated.entries.length, 3);
  assert.equal(generateRecurrences(generated, "2025-04-30").entries.length, 3);
  assert.deepEqual(
    generated.entries.map((e) => e.dueDate),
    ["2025-01-31", "2025-02-28", "2025-03-31"],
  );
  assert.equal(
    generateRecurrences({
      ...data,
      recurrences: [{ ...data.recurrences[0], paused: true }],
    }).entries.length,
    0,
  );
});
test("Renovação estende a data final e marca a última ocorrência", () => {
  const { data, entry } = fixture();
  data.entries = [];
  data.recurrences = [
    {
      ...entry,
      id: "r",
      dueDate: "2025-01-31",
      competence: "2025-01-01",
      frequency: "monthly",
      endDate: "2025-03-31",
      paused: false,
    },
  ];
  const renewed = renewRecurrence(data, "r", 3);
  const recurrence = renewed.recurrences[0];
  assert.equal(recurrence.endDate, "2025-06-30");
  assert.equal(recurrenceLastOccurrence(recurrence), "2025-06-30");
  const last = renewed.entries.find((e) => e.dueDate === "2025-06-30");
  assert.ok(last && isRecurrenceLastMonth(last, recurrence));
  assert.throws(() => renewRecurrence(data, "r", 13));
});
test("Quantidade de repetições calcula a data final a partir do primeiro vencimento", () => {
  assert.equal(
    recurrenceEndDateFromRepetitions("2025-01-31", "monthly", 3),
    "2025-03-31",
  );
  assert.equal(
    recurrenceEndDateFromRepetitions("2025-01-31", "yearly", 2),
    "2026-01-31",
  );
  assert.throws(() =>
    recurrenceEndDateFromRepetitions("2025-01-31", "monthly", 0),
  );
});
test("Importação lê campos com separadores e exige categorias válidas", () => {
  const { data } = fixture();
  data.entries = [];
  const rows = parseCsv(
    'tipo;descricao;valor;competencia;vencimento;categoria;conta\nreceber;"Projeto; etapa 1";"1.000,00";01/01/2025;10/02/2025;Desenvolvimento de software;Nubank PJ',
  );
  const mapping = Object.fromEntries(rows[0].map((c, i) => [c, i]));
  const result = previewImport(rows, mapping, data);
  assert.equal(result.errors.length, 0);
  assert.equal(result.total, 100000);
  data.entries = result.entries;
  assert.equal(previewImport(rows, mapping, data).duplicates, 1);
  rows[1][5] = "Categoria inexistente";
  assert.equal(previewImport(rows, mapping, data).errors.length, 1);
});
test("Backup inválido não pode introduzir pagamento excessivo, anexo executável ou recorrência inválida", () => {
  const { data } = fixture();
  validateData(data);
  data.entries[0].payments = [
    { id: "p", amount: 100001, accountId: "nubank", date: "2025-02-01" },
  ];
  assert.throws(() => validateData(data));
  data.entries[0].payments = [];
  data.entries[0].attachments = [
    { id: "a", name: "x", type: "text/html", data: "data:text/html;base64,x" },
  ];
  assert.throws(() => validateData(data));
});
test("Dados fictícios passam pela mesma validação dos backups", () => {
  validateData(generateRecurrences(seedData()));
});
test("Subcategorias aparecem sob a categoria pai e somam na mesma linha da DRE", () => {
  const { data, entry } = fixture();
  data.categories.push({
    id: "dev-app",
    name: "Aplicativos",
    direction: "income",
    group: "revenue",
    parentId: "dev",
  });
  validateData(data);
  assert.equal(
    categoryLabel(data.categories, "dev-app"),
    "Desenvolvimento de software › Aplicativos",
  );
  assert.deepEqual([...categoryFamily(data.categories, "dev")].sort(), [
    "dev",
    "dev-app",
  ]);
  const options = categoryOptions(
    data.categories,
    (c) => c.direction === "income",
  ).map((o) => o.id);
  assert.equal(options.indexOf("dev-app"), options.indexOf("dev") + 1);
  data.entries.push({ ...entry, id: "sub", categoryId: "dev-app" });
  const month = entry.competence.slice(0, 7);
  assert.equal(dre(data, month).groups.revenue, entry.amount * 2);
});
test("Backup rejeita subcategoria com pai inexistente, de outro tipo ou aninhada", () => {
  const { data } = fixture();
  const sub = {
    id: "sub",
    name: "Sub",
    direction: "income" as const,
    group: "revenue" as const,
    parentId: "missing",
  };
  data.categories.push(sub);
  assert.throws(() => validateData(data), /Subcategoria/);
  sub.parentId = "tax";
  assert.throws(() => validateData(data), /Subcategoria/);
  sub.parentId = "dev";
  validateData(data);
  data.categories.push({ ...sub, id: "sub2", parentId: "sub" });
  assert.throws(() => validateData(data), /Subcategoria/);
});
test("Importação aceita o caminho Categoria › Subcategoria", () => {
  const { data } = fixture();
  data.entries = [];
  data.categories.push({
    id: "dev-app",
    name: "Aplicativos",
    direction: "income",
    group: "revenue",
    parentId: "dev",
  });
  const rows = parseCsv(
    "tipo;descricao;valor;competencia;vencimento;categoria;conta\nreceber;App;100,00;01/01/2025;10/02/2025;Desenvolvimento de software / Aplicativos;Nubank PJ",
  );
  const mapping = Object.fromEntries(rows[0].map((c, i) => [c, i]));
  const result = previewImport(rows, mapping, data);
  assert.deepEqual(result.errors, []);
  assert.equal(result.entries[0].categoryId, "dev-app");
});
test("Baixa em lote quita só o saldo pendente dos selecionados, na conta de cada um", () => {
  const { data, entry } = fixture();
  const partial = settle(
    { ...entry, id: "partial", accountId: "inter" },
    100,
    today(),
    "inter",
  );
  data.entries = [
    { ...entry, accountId: "nubank" },
    partial,
    { ...entry, id: "other" },
    { ...entry, id: "cancelled", cancelled: true },
  ];
  const ids = [entry.id, "partial", "cancelled"];
  const [first, second, other, cancelled] = settleEntries(
    data,
    ids,
    today(),
  ).entries;
  assert.equal(pending(first), 0);
  assert.equal(first.payments[0].accountId, "nubank");
  assert.equal(pending(second), 0);
  assert.equal(second.payments[1].amount, entry.amount - 100);
  assert.equal(second.payments[1].accountId, "inter");
  assert.equal(other.payments.length, 0);
  assert.equal(cancelled.payments.length, 0);
  assert.equal(
    settleEntries(data, ids, today(), "inter").entries[0].payments[0].accountId,
    "inter",
  );
  assert.throws(() => settleEntries(data, ids, "2019-12-31"), /saldo inicial/);
  assert.throws(() => settleEntries(data, ids, today(), "x"), /conta/);
});

test("Próximos dias 20 ficam sempre depois de hoje e atravessam o ano", () => {
  assert.deepEqual(nextMonthDays(20, 2, "2026-12-19"), [
    "2026-12-20",
    "2027-01-20",
  ]);
  assert.deepEqual(nextMonthDays(20, 2, "2026-12-20"), [
    "2027-01-20",
    "2027-02-20",
  ]);
  assert.deepEqual(nextMonthDays(20, 2, "2026-12-22"), [
    "2027-01-20",
    "2027-02-20",
  ]);
});

test("Saldo previsto inclui o que vence na data final e ignora o que vem depois", () => {
  const { data, entry } = fixture();
  data.entries = [
    { ...entry, id: "a", amount: 5000, dueDate: "2026-12-22", payments: [] },
    { ...entry, id: "b", amount: 30000, dueDate: "2027-01-10", payments: [] },
    {
      ...entry,
      id: "c",
      direction: "expense",
      amount: 80000,
      dueDate: "2027-01-20",
      payments: [],
    },
    { ...entry, id: "d", amount: 7000, dueDate: "2027-01-21", payments: [] },
  ];
  const at = (end: string) => projectCash(data, end, undefined, "2026-12-22");
  assert.equal(at("2027-01-19"), 130000);
  assert.equal(at("2027-01-20"), 50000);
  assert.equal(at("2027-02-20"), 57000);
});

test("Formas de pagamento personalizadas são validadas e as padrão seguem valendo", () => {
  const { data, entry } = fixture();
  data.entries = [{ ...entry, payments: [], paymentMethod: "pix" }];
  validateData(data);
  assert.equal(paymentMethodName(data, "pix"), "PIX");
  data.entries[0].paymentMethod = "cash";
  assert.throws(() => validateData(data));
  data.paymentMethods = [{ id: "cash", name: "Dinheiro" }];
  validateData(data);
  assert.equal(paymentMethodName(data, "cash"), "Dinheiro");
  data.paymentMethods = [{ id: "cash", name: "" }];
  assert.throws(() => validateData(data));
});

function series(endDate = "2025-06-10") {
  const { data, entry } = fixture();
  data.entries = [];
  data.recurrences = [
    {
      ...entry,
      id: "r",
      dueDate: "2025-01-10",
      competence: "2025-01-01",
      frequency: "monthly",
      endDate,
      paused: false,
    },
  ];
  const generated = generateRecurrences(data);
  // January is settled, so it keeps its amount and dates in every scope.
  generated.entries[0] = settle(
    generated.entries[0],
    100000,
    "2025-01-10",
    "nubank",
  );
  return generated;
}
const byDue = (data: FinanceData) =>
  data.entries.slice().sort((a, b) => a.dueDate.localeCompare(b.dueDate));

test("Editar os próximos preserva as ocorrências anteriores e atualiza a recorrência", () => {
  const data = series();
  data.entries[4] = { ...data.entries[4], notes: "Ajuste próprio" };
  const next = editRecurringEntries(
    data,
    "r:2025-03-10",
    { amount: 120000, description: "Novo plano" },
    "next",
  );
  validateData(next);
  assert.deepEqual(
    byDue(next).map((e) => e.amount),
    [100000, 100000, 120000, 120000, 120000, 120000],
  );
  assert.equal(next.entries[1].description, "Projeto de software");
  assert.equal(next.entries[4].notes, "Ajuste próprio");
  assert.equal(next.recurrences[0].amount, 120000);
  assert.equal(next.recurrences[0].description, "Novo plano");
  assert.equal(next.recurrences[0].dueDate, "2025-01-10");
});
test("Editar todos alcança as anteriores, mas mantém o valor das que já têm baixa", () => {
  const next = editRecurringEntries(
    series(),
    "r:2025-03-10",
    { amount: 120000, description: "Novo plano" },
    "all",
  );
  validateData(next);
  assert.deepEqual(
    byDue(next).map((e) => e.amount),
    [100000, 120000, 120000, 120000, 120000, 120000],
  );
  assert.ok(next.entries.every((e) => e.description === "Novo plano"));
  assert.equal(pending(next.entries[0]), 0);
});
test("Mudar o vencimento em série desloca as datas sem duplicar ocorrências", () => {
  const following = editRecurringEntries(
    series(),
    "r:2025-03-10",
    { dueDate: "2025-03-31" },
    "next",
  );
  validateData(following);
  assert.deepEqual(
    byDue(following).map((e) => e.dueDate),
    [
      "2025-01-10",
      "2025-02-10",
      "2025-03-31",
      "2025-04-30",
      "2025-05-31",
      "2025-06-30",
    ],
  );
  assert.ok(
    following.entries.every(
      (e) => e.recurrenceId === following.recurrences[0].id,
    ),
  );
  assert.deepEqual(
    byDue(following).map((e) => e.competence.slice(0, 7)),
    ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05", "2025-06"],
  );
  assert.equal(generateRecurrences(following).entries.length, 6);

  // Moving into the month of an earlier occurrence must not collide with it.
  const earlier = editRecurringEntries(
    series(),
    "r:2025-03-10",
    { dueDate: "2025-02-10" },
    "next",
  );
  validateData(earlier);
  assert.equal(earlier.entries.length, 6);

  const all = editRecurringEntries(
    series(),
    "r:2025-03-10",
    { dueDate: "2025-03-15" },
    "all",
  );
  validateData(all);
  assert.deepEqual(
    byDue(all).map((e) => e.dueDate),
    [
      "2025-01-10",
      "2025-02-15",
      "2025-03-15",
      "2025-04-15",
      "2025-05-15",
      "2025-06-15",
    ],
  );
  const again = editRecurringEntries(
    all,
    byDue(all)[3].id,
    { dueDate: "2025-04-20" },
    "all",
  );
  validateData(again);
  assert.deepEqual(
    byDue(again).map((e) => e.dueDate.slice(8)),
    ["10", "20", "20", "20", "20", "20"],
  );
});
test("Edição em série sem data final continua gerando ocorrências com os novos dados", () => {
  const data = series("");
  const count = data.entries.length;
  const next = editRecurringEntries(
    data,
    "r:2025-03-10",
    { dueDate: "2025-03-05", competence: "2025-02-01", amount: 5000 },
    "next",
  );
  validateData(next);
  const later = generateRecurrences(next, addMonths(today(), 12));
  validateData(later);
  assert.ok(later.entries.length > count);
  const last = byDue(later).at(-1)!;
  assert.equal(last.amount, 5000);
  assert.equal(last.dueDate.slice(8), "05");
  assert.equal(
    addMonths(last.competence, 1).slice(0, 7),
    last.dueDate.slice(0, 7),
  );
  assert.equal(
    new Set(later.entries.map((e) => e.dueDate.slice(0, 7))).size,
    later.entries.length,
  );
});
test("Somente os campos alterados no formulário entram na edição em série", () => {
  const { entry } = fixture();
  assert.deepEqual(changedValues(entry, { ...entry, amount: 5 }), {
    amount: 5,
  });
  assert.deepEqual(changedValues(entry, { ...entry }), {});
});
