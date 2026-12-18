import {
  accountBalance,
  addMonths,
  audit,
  type Account,
  type Category,
  type Contact,
  type Direction,
  type Entry,
  type FinanceData,
  type Group,
  type Payment,
  type Transfer,
  today,
  uid,
  validDate,
  validateData,
} from "./finance";

/* ------------------------------------------------------------------ */
/* Bling data, as collected from the API v3                            */
/* ------------------------------------------------------------------ */

export type BlingKind = "pagar" | "receber";

export type BlingConta = {
  id: number;
  kind: BlingKind;
  /** 1 aberto, 2 pago, 3 parcial, 4 devolvido, 5 cancelado */
  situacao: number;
  valor: number;
  vencimento: string;
  dataEmissao: string;
  competencia: string;
  numeroDocumento: string;
  historico: string;
  origem: string;
  contatoId: number;
  categoriaId: number;
  portadorId: number;
  borderos: number[];
};

export type BlingPagamento = {
  contatoId: number;
  numeroDocumento: string;
  valorPago: number;
  juros: number;
  desconto: number;
  acrescimo: number;
  tarifa: number;
};

export type BlingBordero = {
  id: number;
  data: string;
  portadorId: number;
  pagamentos: BlingPagamento[];
};

export type BlingContato = {
  id: number;
  nome: string;
  documento: string;
  email: string;
};

/** A cash and bank movement (extrato) of a Bling financial account. */
export type BlingCaixa = {
  id: string;
  debCred: "C" | "D";
  valor: number;
  data: string;
  /** caixa, duplicata (conta a pagar/receber), bordero (baixa) or estoque */
  origemTipo: string;
  origemId: number;
  contaFinanceiraId: number;
  contatoId: number;
  descricao: string;
  observacoes: string;
  /** Fields below come from the detail and are only read for movements
   * that no conta explains. */
  categoriaId: number;
  competencia: string;
  transferencia: boolean;
  ajusteSaldo: boolean;
};

export type BlingSnapshot = {
  year: number;
  contas: BlingConta[];
  borderos: Record<number, BlingBordero>;
  caixas: BlingCaixa[];
  categorias: Array<{ id: number; nome: string; tipo: number; paiId: number }>;
  contasFinanceiras: Array<{ id: number; nome: string }>;
  contatos: Record<number, BlingContato>;
  /** Contas found in the listings but not imported (cancelled/returned). */
  ignored: { cancelled: number; returned: number };
};

/* ------------------------------------------------------------------ */
/* HTTP access through /api/bling/request                              */
/* ------------------------------------------------------------------ */

export type BlingQuery = Record<string, string | number>;
export type BlingGet = (path: string, query?: BlingQuery) => Promise<unknown>;

export class BlingAuthError extends Error {
  constructor() {
    super("A conexão com o Bling expirou. Conecte o Bling novamente.");
  }
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * GETs Bling resources through the Maney proxy, one at a time and spaced to
 * stay under the account limit of 3 requests per second. 429 and 5xx answers
 * are retried with a growing pause.
 */
export function blingGetter({
  fetcher = (input: string, init?: RequestInit) => fetch(input, init),
  wait = sleep,
  interval = 400,
  retries = 6,
  signal,
}: {
  fetcher?: (input: string, init?: RequestInit) => Promise<Response>;
  wait?: (ms: number) => Promise<void>;
  interval?: number;
  retries?: number;
  signal?: AbortSignal;
} = {}): BlingGet {
  let last = 0;
  return async (path, query = {}) => {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new Error("Importação interrompida.");
      const gap = last + interval - Date.now();
      if (gap > 0) await wait(gap);
      last = Date.now();
      const params = new URLSearchParams({ path });
      for (const [key, value] of Object.entries(query))
        params.set(key, String(value));
      let response: Response | null = null;
      try {
        response = await fetcher("/api/bling/request?" + params, {
          headers: { "X-Maney-Workspace": "1" },
          cache: "no-store",
          signal,
        });
      } catch (error) {
        if (signal?.aborted) throw new Error("Importação interrompida.");
        if (attempt >= retries) throw error;
      }
      if (response?.ok) return response.json();
      if (response?.status === 401) throw new BlingAuthError();
      const retryable =
        !response || response.status === 429 || response.status >= 500;
      if (!retryable || attempt >= retries) {
        const body = (await response?.json().catch(() => null)) as {
          error?: string | { description?: string; message?: string };
        } | null;
        const detail =
          typeof body?.error === "string"
            ? body.error
            : body?.error?.description || body?.error?.message;
        throw new Error(
          "O Bling respondeu com erro em " +
            path +
            (detail ? ": " + detail : "."),
        );
      }
      await wait(1500 * (attempt + 1));
    }
  };
}

/* ------------------------------------------------------------------ */
/* Collection                                                          */
/* ------------------------------------------------------------------ */

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === "object" ? (v as Raw) : {});
const num = (v: unknown) => {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
};
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const day = (v: unknown) => {
  const s = str(v).slice(0, 10);
  return validDate(s) ? s : "";
};
const idOf = (v: unknown) => num(obj(v).id);
const list = (v: unknown) => {
  const data = obj(v).data;
  return Array.isArray(data) ? data.map(obj) : [];
};
/** Detail payloads come wrapped in `data`, except where the spec says not. */
const single = (v: unknown) => {
  const data = obj(v).data;
  return data && typeof data === "object" ? obj(data) : obj(v);
};

export type BlingProgress = { step: string; done: number; total: number };

const pageSize = 100;

/**
 * Reads every page of a listing. Stops on a short or empty page, and also
 * when a page only repeats rows already seen, in case `pagina` is ignored.
 */
async function paginate(
  get: BlingGet,
  path: string,
  query: BlingQuery = {},
  sendLimit = true,
) {
  const rows: Raw[] = [];
  const seen = new Set<string>();
  for (let pagina = 1; pagina <= 2000; pagina++) {
    const page = list(
      await get(path, {
        ...query,
        pagina,
        ...(sendLimit ? { limite: pageSize } : {}),
      }),
    );
    const fresh = page.filter((row) => {
      const id = String(row.id ?? "");
      if (!id) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    rows.push(...fresh);
    if (!fresh.length || (sendLimit && page.length < pageSize)) break;
  }
  return rows;
}

function parseConta(kind: BlingKind, raw: Raw): BlingConta {
  const origem = obj(raw.origem);
  const origemTexto = [str(origem.tipoOrigem), str(origem.numero)]
    .filter(Boolean)
    .join(" ");
  return {
    id: num(raw.id),
    kind,
    situacao: num(raw.situacao),
    valor: num(raw.valor),
    vencimento: day(raw.vencimento),
    dataEmissao: day(raw.dataEmissao),
    competencia: day(raw.competencia),
    numeroDocumento: str(raw.numeroDocumento),
    historico: str(raw.historico),
    origem: origemTexto,
    contatoId: idOf(raw.contato),
    categoriaId: idOf(raw.categoria),
    portadorId: idOf(raw.portador),
    borderos: Array.isArray(raw.borderos)
      ? raw.borderos.map((b) => num(typeof b === "object" ? idOf(b) : b))
      : [],
  };
}

function parseBordero(raw: Raw): BlingBordero {
  return {
    id: num(raw.id),
    data: day(raw.data),
    portadorId: idOf(raw.portador),
    pagamentos: (Array.isArray(raw.pagamentos) ? raw.pagamentos : [])
      .map(obj)
      .map((p) => ({
        contatoId: idOf(p.contato),
        numeroDocumento: str(p.numeroDocumento),
        valorPago: num(p.valorPago),
        juros: num(p.juros),
        desconto: num(p.desconto),
        acrescimo: num(p.acrescimo),
        tarifa: num(p.tarifa),
      })),
  };
}

function parseContato(raw: Raw): BlingContato {
  return {
    id: num(raw.id),
    nome: str(raw.nome),
    documento: str(raw.numeroDocumento) || str(raw.cnpj),
    email: str(raw.email),
  };
}

function parseCaixa(raw: Raw): BlingCaixa {
  const origem = obj(raw.origem);
  // The statement sends debits as negative values; the side comes from
  // debCred, or from the sign when debCred is missing.
  const valor = num(raw.valor);
  const side = str(raw.debCred).toUpperCase();
  return {
    id: String(raw.id ?? ""),
    debCred: side === "C" || (side !== "D" && valor > 0) ? "C" : "D",
    valor: Math.abs(valor),
    data: day(raw.data),
    origemTipo: str(origem.tipo),
    origemId: num(origem.id),
    contaFinanceiraId: idOf(raw.contaFinanceira),
    contatoId: idOf(raw.contato),
    descricao: str(raw.descricao),
    observacoes: str(raw.observacoes),
    categoriaId: 0,
    competencia: "",
    transferencia: false,
    ajusteSaldo: false,
  };
}

// The statement listing only brings origem.id; the type is in the detail.
// Bling ids are unique across resources, so matching the id is enough.
const fromBordero = (caixa: BlingCaixa, isBordero: (id: number) => boolean) =>
  (!caixa.origemTipo || caixa.origemTipo === "bordero") &&
  isBordero(caixa.origemId);
const fromConta = (caixa: BlingCaixa, isConta: (id: number) => boolean) =>
  (!caixa.origemTipo || caixa.origemTipo === "duplicata") &&
  isConta(caixa.origemId);

/** Whether a movement is already represented by an imported conta. */
function explainedCaixa(
  caixa: BlingCaixa,
  borderos: Record<number, BlingBordero>,
  contaIds: Set<number>,
) {
  return (
    fromBordero(caixa, (id) => !!borderos[id]) ||
    fromConta(caixa, (id) => contaIds.has(id))
  );
}

/**
 * Collects everything financial that touches the given year: contas a pagar
 * and a receber issued, due or settled in it (with details and borderôs),
 * every cash and bank movement, categories, financial accounts and contacts.
 */
export async function collectBlingYear(
  get: BlingGet,
  year: number,
  onProgress: (progress: BlingProgress) => void = () => {},
): Promise<BlingSnapshot> {
  const start = year + "-01-01";
  const end = year + "-12-31";

  onProgress({ step: "Cadastros do Bling", done: 0, total: 2 });
  const categorias = (await paginate(get, "categorias/receitas-despesas")).map(
    (c) => ({
      id: num(c.id),
      nome: str(c.descricao),
      tipo: num(c.tipo),
      paiId: num(c.idCategoriaPai),
    }),
  );
  onProgress({ step: "Cadastros do Bling", done: 1, total: 2 });
  const contasFinanceiras = (await paginate(get, "contas-contabeis")).map(
    (c) => ({ id: num(c.id), nome: str(c.descricao) }),
  );

  const contatos: Record<number, BlingContato> = {};
  const listed = new Map<string, { kind: BlingKind; id: number }>();
  const ignored = { cancelled: 0, returned: 0 };
  const filters: Array<[BlingKind, BlingQuery]> = [
    ["pagar", { dataEmissaoInicial: start, dataEmissaoFinal: end }],
    ["pagar", { dataVencimentoInicial: start, dataVencimentoFinal: end }],
    ["pagar", { dataPagamentoInicial: start, dataPagamentoFinal: end }],
    ["receber", { tipoFiltroData: "E", dataInicial: start, dataFinal: end }],
    ["receber", { tipoFiltroData: "V", dataInicial: start, dataFinal: end }],
    ["receber", { tipoFiltroData: "R", dataInicial: start, dataFinal: end }],
  ];
  for (const [index, [kind, query]] of filters.entries()) {
    onProgress({ step: "Listando contas", done: index, total: filters.length });
    for (const row of await paginate(get, "contas/" + kind, query)) {
      const id = num(row.id);
      const key = kind + ":" + id;
      if (!id || listed.has(key)) continue;
      const contato = obj(row.contato);
      if (num(contato.id) && str(contato.nome))
        contatos[num(contato.id)] = parseContato(contato);
      const situacao = num(row.situacao);
      if (situacao === 5 || situacao === 4) {
        listed.set(key, { kind, id: 0 });
        if (situacao === 5) ignored.cancelled++;
        else ignored.returned++;
        continue;
      }
      listed.set(key, { kind, id });
    }
  }

  const toFetch = Array.from(listed.values()).filter((item) => item.id);
  const contas: BlingConta[] = [];
  for (const [index, item] of toFetch.entries()) {
    onProgress({
      step: "Detalhando contas",
      done: index,
      total: toFetch.length,
    });
    contas.push(
      parseConta(
        item.kind,
        single(await get("contas/" + item.kind + "/" + item.id)),
      ),
    );
  }

  const borderoIds = Array.from(
    new Set(contas.flatMap((c) => c.borderos).filter(Boolean)),
  );
  const borderos: Record<number, BlingBordero> = {};
  for (const [index, id] of borderoIds.entries()) {
    onProgress({ step: "Lendo baixas", done: index, total: borderoIds.length });
    borderos[id] = parseBordero(single(await get("borderos/" + id)));
  }

  onProgress({ step: "Lendo extratos de caixa e bancos", done: 0, total: 1 });
  const caixas = (
    await paginate(
      get,
      "caixas",
      {
        dataInicial: start,
        dataFinal: end,
        situacao: "R",
        situacaoConciliacao: 3,
      },
      false,
    )
  ).map((row) => {
    const contato = obj(row.contato);
    if (num(contato.id) && str(contato.nome) && !contatos[num(contato.id)])
      contatos[num(contato.id)] = parseContato(contato);
    return parseCaixa(row);
  });

  // Movements that no conta explains are imported on their own and need
  // their category, competence and transfer flag from the detail.
  const contaIds = new Set(contas.map((c) => c.id));
  const loose = caixas.filter(
    (c) => c.id && !explainedCaixa(c, borderos, contaIds),
  );
  for (const [index, caixa] of loose.entries()) {
    onProgress({
      step: "Detalhando lançamentos de caixa",
      done: index,
      total: loose.length,
    });
    const detail = single(await get("caixas/" + caixa.id));
    caixa.categoriaId = idOf(detail.categoria);
    caixa.competencia = day(detail.competencia);
    caixa.transferencia = str(detail.transferencia) === "S";
    caixa.ajusteSaldo = str(detail.saldo) === "S";
    caixa.origemTipo = str(obj(detail.origem).tipo) || caixa.origemTipo;
  }

  const missing = Array.from(
    new Set(
      [
        ...contas.map((c) => c.contatoId),
        ...loose.map((c) => c.contatoId),
      ].filter((id) => id && !contatos[id]),
    ),
  );
  for (const [index, id] of missing.entries()) {
    onProgress({ step: "Lendo contatos", done: index, total: missing.length });
    const contato = parseContato(single(await get("contatos/" + id)));
    if (contato.nome) contatos[id] = { ...contato, id };
  }
  onProgress({ step: "Concluído", done: 1, total: 1 });

  return {
    year,
    contas,
    borderos,
    caixas,
    categorias,
    contasFinanceiras,
    contatos,
    ignored,
  };
}

/* ------------------------------------------------------------------ */
/* Synchronization plan                                                */
/* ------------------------------------------------------------------ */

/** Choice that asks the sync to create the item in Maney. */
export const createNew = "__new__";

export type BlingChoices = {
  /** Category key → Maney category id or createNew */
  categories: Record<string, string>;
  /** Bling account id → Maney account id or createNew */
  accounts: Record<string, string>;
  /** Balance in cents on Dec 31 of the previous year, by balance target key */
  balances: Record<string, number>;
};

export const emptyChoices: BlingChoices = {
  categories: {},
  accounts: {},
  balances: {},
};

export type BlingSourceItem = {
  key: string;
  name: string;
  count: number;
  direction?: Direction;
  /** Current choice: a Maney id or createNew. */
  target: string;
};

export type BlingBalanceTarget = {
  key: string;
  name: string;
  isNew: boolean;
  balance: number;
  defaultBalance: number;
};

export type BlingReconciliation = {
  key: string;
  name: string;
  opening: number;
  blingIn: number;
  blingOut: number;
  maneyIn: number;
  maneyOut: number;
};

type Totals = {
  count: number;
  amount: number;
  open: number;
  openAmount: number;
};

export type BlingSyncPlan = {
  result: FinanceData;
  sources: { categories: BlingSourceItem[]; accounts: BlingSourceItem[] };
  balances: BlingBalanceTarget[];
  errors: string[];
  warnings: string[];
  removed: { entries: number; transfers: number; recurrences: number };
  imported: {
    entries: number;
    replaced: number;
    adjustments: number;
    movements: number;
    transfers: number;
  };
  created: { contacts: number; categories: number; accounts: number };
  totals: { receivable: Totals; payable: Totals };
  reconciliation: BlingReconciliation[];
};

const adjustment = (name: string, direction: Direction, group: Group) => ({
  name,
  direction,
  group,
});
const adjustmentCategories: Record<
  string,
  { name: string; direction: Direction; group: Group }
> = {
  "adj:income:juros": adjustment(
    "Juros e multas recebidos",
    "income",
    "financialIncome",
  ),
  "adj:expense:juros": adjustment(
    "Juros e multas pagos",
    "expense",
    "financialExpense",
  ),
  "adj:income:desconto": adjustment(
    "Descontos obtidos",
    "income",
    "financialIncome",
  ),
  "adj:expense:desconto": adjustment(
    "Descontos concedidos",
    "expense",
    "deductions",
  ),
  "adj:expense:tarifa": adjustment(
    "Tarifas de pagamento",
    "expense",
    "financialExpense",
  ),
  "adj:income:transferencia": adjustment(
    "Transferências do Bling",
    "income",
    "excluded",
  ),
  "adj:expense:transferencia": adjustment(
    "Transferências do Bling",
    "expense",
    "excluded",
  ),
  "adj:income:ajuste": adjustment(
    "Ajustes de saldo do Bling",
    "income",
    "excluded",
  ),
  "adj:expense:ajuste": adjustment(
    "Ajustes de saldo do Bling",
    "expense",
    "excluded",
  ),
  "adj:income:diferenca": adjustment(
    "Diferenças de baixa do Bling",
    "income",
    "excluded",
  ),
  "adj:expense:diferenca": adjustment(
    "Diferenças de baixa do Bling",
    "expense",
    "excluded",
  ),
};

const directionOf = (kind: BlingKind): Direction =>
  kind === "receber" ? "income" : "expense";
const opposite = (direction: Direction): Direction =>
  direction === "income" ? "expense" : "income";
const sign = (direction: Direction) => (direction === "income" ? 1 : -1);
const cents = (value: number) => Math.round(value * 100);
const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("pt-BR");
const digits = (value: string) => value.replace(/\D/g, "");
const brl = (value: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    value / 100,
  );

export const blingImportKey = (kind: BlingKind, id: number) =>
  "bling-api:" + kind + ":" + id;

function pagamentoFor(conta: BlingConta, bordero: BlingBordero) {
  if (bordero.pagamentos.length === 1) return bordero.pagamentos[0];
  const sameContact = bordero.pagamentos.filter(
    (p) => p.contatoId === conta.contatoId,
  );
  if (sameContact.length === 1) return sameContact[0];
  const sameDocument = sameContact.filter(
    (p) => p.numeroDocumento === conta.numeroDocumento,
  );
  return sameDocument.length === 1 ? sameDocument[0] : null;
}

/** Bling account of a conta: its portador or, if empty, its first settlement. */
function contaAccount(snapshot: BlingSnapshot, conta: BlingConta) {
  if (conta.portadorId) return conta.portadorId;
  for (const id of conta.borderos) {
    const portador = snapshot.borderos[id]?.portadorId;
    if (portador) return portador;
  }
  return 0;
}

type Part = {
  conta: BlingConta;
  borderoId: number;
  direction: Direction;
  principal: number;
  extra: number;
  discount: number;
  fee: number;
  date: string;
  accountId: string;
  contactId: string;
  description: string;
};

/**
 * Builds the Maney data that mirrors Bling for the snapshot year. Bling is
 * the source of truth: every Maney entry issued, due or settled in the year
 * and every transfer in the year is replaced by what Bling has, recurrences
 * stop generating inside the year, and account opening balances are set so
 * the balance on Dec 31 of the previous year is the one informed.
 */
export function planBlingSync(
  snapshot: BlingSnapshot,
  data: FinanceData,
  choices: BlingChoices = emptyChoices,
  now = today(),
): BlingSyncPlan {
  const year = snapshot.year;
  const start = year + "-01-01";
  const end = year + "-12-31";
  const previousEnd = year - 1 + "-12-31";
  const inYear = (date: string) => date >= start && date <= end;
  const errors: string[] = [];
  // Debits come negative from Bling; the side is in debCred.
  const caixas = snapshot.caixas.map((c) => ({
    ...c,
    valor: Math.abs(c.valor),
  }));
  const warnings: string[] = [];

  /* Categories ------------------------------------------------------- */
  const blingCategories = new Map(snapshot.categorias.map((c) => [c.id, c]));
  const categorySources = new Map<string, BlingSourceItem>();
  const categoryIds = new Map<string, string>();
  const newCategories: Category[] = [];
  const categoryInfo = (key: string) => {
    const known = adjustmentCategories[key];
    if (known) return { ...known, blingId: 0 };
    const [direction, id] = key.split(":") as [Direction, string];
    const blingId = Number(id);
    return {
      name:
        blingCategories.get(blingId)?.nome ||
        (blingId
          ? "Categoria " + blingId + " do Bling"
          : "Sem categoria no Bling"),
      direction,
      group: (direction === "income" ? "revenue" : "operating") as Group,
      blingId,
    };
  };
  const topAncestor = (id: number) => {
    let current = id;
    for (let i = 0; i < 10; i++) {
      const parent = blingCategories.get(current)?.paiId;
      if (!parent || !blingCategories.has(parent)) break;
      current = parent;
    }
    return current;
  };
  const resolveCategory = (key: string, count = true): string => {
    const info = categoryInfo(key);
    let target = choices.categories[key];
    if (
      !target ||
      (target !== createNew &&
        !data.categories.some(
          (c) => c.id === target && c.direction === info.direction,
        ))
    )
      target =
        data.categories.find(
          (c) =>
            !c.archived &&
            c.direction === info.direction &&
            fold(c.name) === fold(info.name),
        )?.id ?? createNew;
    if (count) {
      const source = categorySources.get(key);
      if (source) source.count++;
      else
        categorySources.set(key, {
          key,
          name: info.name,
          count: 1,
          direction: info.direction,
          target,
        });
    }
    const cached = categoryIds.get(key);
    if (cached) return cached;
    let id = target;
    if (target === createNew) {
      let parentId: string | undefined;
      let group = info.group;
      const top = info.blingId ? topAncestor(info.blingId) : 0;
      if (top && top !== info.blingId) {
        const pid = resolveCategory(info.direction + ":" + top, false);
        const parent =
          data.categories.find((c) => c.id === pid) ??
          newCategories.find((c) => c.id === pid);
        if (parent && !parent.parentId && parent.direction === info.direction) {
          parentId = parent.id;
          group = parent.group;
        }
      }
      const category: Category = {
        id: uid(),
        name: info.name,
        direction: info.direction,
        group,
        ...(parentId ? { parentId } : {}),
      };
      newCategories.push(category);
      id = category.id;
    }
    categoryIds.set(key, id);
    return id;
  };

  /* Accounts --------------------------------------------------------- */
  const accountSources = new Map<string, BlingSourceItem>();
  const accountIds = new Map<number, string>();
  const newAccounts = new Map<string, Account>();
  const balanceKeys = new Map<string, string>();
  const accountName = (id: number) =>
    snapshot.contasFinanceiras.find((c) => c.id === id)?.nome ||
    (id ? "Conta " + id + " do Bling" : "Sem conta financeira no Bling");
  const resolveAccount = (blingId: number, count = true): string => {
    const key = String(blingId);
    let target = choices.accounts[key];
    if (
      !target ||
      (target !== createNew && !data.accounts.some((a) => a.id === target))
    )
      target =
        data.accounts.find(
          (a) => !a.archived && fold(a.name) === fold(accountName(blingId)),
        )?.id ?? createNew;
    const source = accountSources.get(key);
    if (source) source.count += count ? 1 : 0;
    else
      accountSources.set(key, {
        key,
        name: accountName(blingId),
        count: count ? 1 : 0,
        target,
      });
    const cached = accountIds.get(blingId);
    if (cached) return cached;
    let id = target;
    if (target === createNew) {
      const account: Account = {
        id: uid(),
        name: accountName(blingId),
        bank: "",
        opening: 0,
        openingDate: start,
      };
      newAccounts.set(key, account);
      id = account.id;
      balanceKeys.set(id, "bling:" + key);
    } else balanceKeys.set(id, id);
    accountIds.set(blingId, id);
    return id;
  };

  /* Contacts --------------------------------------------------------- */
  const contactIds = new Map<number, string>();
  const newContacts: Contact[] = [];
  const resolveContact = (blingId: number, direction: Direction) => {
    if (!blingId) return "";
    let id = contactIds.get(blingId);
    if (id === undefined) {
      const contato = snapshot.contatos[blingId];
      const importKey = "bling-api:contato:" + blingId;
      const document = digits(contato?.documento ?? "");
      const existing = !contato?.nome
        ? undefined
        : data.contacts.find((c) => c.importKey === importKey) ||
          (document
            ? data.contacts.find((c) => digits(c.document) === document)
            : undefined) ||
          data.contacts.find(
            (c) =>
              fold(c.name) === fold(contato.nome) &&
              (!document || !digits(c.document)),
          );
      if (existing) id = existing.id;
      else if (contato?.nome) {
        const contact: Contact = {
          id: uid(),
          name: contato.nome,
          type: direction === "income" ? "client" : "supplier",
          email: contato.email,
          document: contato.documento,
          importKey,
        };
        newContacts.push(contact);
        id = contact.id;
      } else id = "";
      contactIds.set(blingId, id);
    }
    const created = newContacts.find((c) => c.id === id);
    if (
      created &&
      created.type !== (direction === "income" ? "client" : "supplier")
    )
      created.type = "both";
    return id;
  };

  /* Entries ---------------------------------------------------------- */
  const previous = new Map(
    data.entries
      .filter((e) => e.importKey?.startsWith("bling-api:"))
      .map((e) => [e.importKey!, e]),
  );
  const entries: Entry[] = [];
  let replaced = 0;
  const makeEntry = (fields: {
    key: string;
    direction: Direction;
    description: string;
    amount: number;
    competence: string;
    dueDate: string;
    categoryId: string;
    accountId: string;
    contactId: string;
    notes: string;
    payments: Payment[];
  }) => {
    const before = previous.get(fields.key);
    if (before) replaced++;
    entries.push({
      id: before?.id ?? uid(),
      direction: fields.direction,
      description: fields.description.slice(0, 200) || "Lançamento do Bling",
      amount: fields.amount,
      competence: fields.competence,
      dueDate: fields.dueDate,
      categoryId: fields.categoryId,
      accountId: fields.accountId,
      contactId: fields.contactId,
      service: before?.service ?? "",
      project: before?.project ?? "",
      notes: fields.notes,
      importKey: fields.key,
      payments: fields.payments,
      attachments: before?.attachments ?? [],
      history: before
        ? [...before.history, audit("Sincronizado com o Bling.")]
        : [audit("Importado do Bling.")],
    });
  };

  const totals = {
    receivable: { count: 0, amount: 0, open: 0, openAmount: 0 },
    payable: { count: 0, amount: 0, open: 0, openAmount: 0 },
  };
  const parts = new Map<number, Part[]>();
  const usedDuplicatas = new Set<string>();
  let assumedSettlements = 0;
  let unidentified = 0;
  const label = (conta: BlingConta) =>
    (conta.kind === "pagar" ? "Conta a pagar" : "Conta a receber") +
    " #" +
    conta.id;

  for (const conta of snapshot.contas) {
    const direction = directionOf(conta.kind);
    if (!conta.vencimento) {
      errors.push(label(conta) + ": vencimento inválido no Bling.");
      continue;
    }
    const face = cents(conta.valor);
    if (face <= 0) {
      warnings.push(label(conta) + " tem valor zero e não foi importada.");
      continue;
    }
    const categoryKey = direction + ":" + conta.categoriaId;
    const categoryId = resolveCategory(categoryKey);
    const accountId = resolveAccount(contaAccount(snapshot, conta));
    const contactId = resolveContact(conta.contatoId, direction);
    const contactName = snapshot.contatos[conta.contatoId]?.nome ?? "";
    const description =
      conta.historico ||
      conta.origem ||
      [contactName, categoryInfo(categoryKey).name].filter(Boolean).join(" · ");

    const own: Part[] = [];
    for (const borderoId of conta.borderos) {
      const bordero = snapshot.borderos[borderoId];
      const pagamento = bordero && pagamentoFor(conta, bordero);
      if (!bordero || !pagamento || !bordero.data) {
        unidentified++;
        continue;
      }
      if (bordero.data > now) {
        errors.push(label(conta) + ": baixa com data futura.");
        continue;
      }
      const extra = cents(pagamento.juros + pagamento.acrescimo);
      const discount = cents(pagamento.desconto);
      const part: Part = {
        conta,
        borderoId,
        direction,
        principal: Math.max(0, cents(pagamento.valorPago) - extra + discount),
        extra,
        discount,
        fee: cents(pagamento.tarifa),
        date: bordero.data,
        accountId: bordero.portadorId
          ? resolveAccount(bordero.portadorId)
          : accountId,
        contactId,
        description,
      };
      own.push(part);
      parts.set(borderoId, [...(parts.get(borderoId) ?? []), part]);
    }
    // What exceeds the face value is treated as interest.
    let room = face;
    for (const part of own) {
      const applied = Math.min(part.principal, room);
      part.extra += part.principal - applied;
      part.principal = applied;
      room -= applied;
    }
    const payments: Payment[] = own
      .filter((part) => part.principal > 0)
      .map((part) => ({
        id: "bling-bordero-" + part.borderoId,
        amount: part.principal,
        date: part.date,
        accountId: part.accountId,
      }));

    if (!conta.borderos.length) {
      // Settled straight from the conta: the bank movement points to it.
      for (const caixa of caixas) {
        if (
          !fromConta(caixa, (id) => id === conta.id) ||
          !caixa.data ||
          caixa.data > now
        )
          continue;
        usedDuplicatas.add(caixa.id);
        const amount = Math.min(cents(caixa.valor), room);
        if (amount <= 0) continue;
        room -= amount;
        payments.push({
          id: "bling-caixa-" + caixa.id,
          amount,
          date: caixa.data,
          accountId: resolveAccount(caixa.contaFinanceiraId),
        });
      }
      if (conta.situacao === 2 && !payments.length && conta.vencimento <= now) {
        assumedSettlements++;
        payments.push({
          id: "bling-baixa-" + conta.kind + "-" + conta.id,
          amount: face,
          date: conta.vencimento,
          accountId,
        });
      }
    }

    const paidTotal = payments.reduce((s, p) => s + p.amount, 0);
    // Bling says it is settled although payments do not reach the face value
    // and no discount explains it: keep it settled at the paid amount.
    const amount =
      conta.situacao === 2 && paidTotal > 0 && paidTotal < face
        ? paidTotal
        : face;
    makeEntry({
      key: blingImportKey(conta.kind, conta.id),
      direction,
      description,
      amount,
      competence: conta.competencia || conta.dataEmissao || conta.vencimento,
      dueDate: conta.vencimento,
      categoryId,
      accountId,
      contactId,
      notes: [
        "Importado do Bling (" +
          (conta.kind === "pagar" ? "conta a pagar" : "conta a receber") +
          " #" +
          conta.id +
          ").",
        conta.numeroDocumento && "Nº documento: " + conta.numeroDocumento,
        conta.origem && "Origem: " + conta.origem,
        amount !== face &&
          "Valor no Bling: " + brl(face) + "; quitado por " + brl(amount) + ".",
      ]
        .filter(Boolean)
        .join(" · "),
      payments,
    });
    const bucket =
      conta.kind === "receber" ? totals.receivable : totals.payable;
    bucket.count++;
    bucket.amount += amount;
    if (paidTotal < amount) {
      bucket.open++;
      bucket.openAmount += amount - paidTotal;
    }
  }

  /* Interest, discounts, fees and differences per borderô ------------- */
  const borderoCash = new Map<number, number>();
  for (const caixa of caixas)
    if (fromBordero(caixa, (id) => parts.has(id)))
      borderoCash.set(
        caixa.origemId,
        (borderoCash.get(caixa.origemId) ?? 0) +
          (caixa.debCred === "C" ? 1 : -1) * cents(caixa.valor),
      );
  let adjustments = 0;
  let differences = 0;
  const addAdjustment = (
    part: Part,
    kind: "juros" | "desconto" | "tarifa" | "diferenca",
    direction: Direction,
    amount: number,
    title: string,
  ) => {
    if (amount <= 0) return;
    adjustments++;
    const id = part.borderoId + ":" + part.conta.kind + ":" + part.conta.id;
    makeEntry({
      key: "bling-api:ajuste:" + id + ":" + kind,
      direction,
      description: title + " · " + part.description,
      amount,
      competence: part.date,
      dueDate: part.date,
      categoryId: resolveCategory("adj:" + direction + ":" + kind),
      accountId: part.accountId,
      contactId: part.contactId,
      notes:
        title +
        " da baixa (borderô " +
        part.borderoId +
        ") da " +
        label(part.conta).toLowerCase() +
        " no Bling.",
      payments: [
        {
          id: "bling-ajuste-" + part.borderoId + "-" + kind,
          amount,
          date: part.date,
          accountId: part.accountId,
        },
      ],
    });
  };
  for (const [borderoId, list] of parts) {
    const withoutFees = list.reduce(
      (s, p) => s + sign(p.direction) * (p.principal + p.extra - p.discount),
      0,
    );
    const fees = list.reduce((s, p) => s + p.fee, 0);
    const bling = borderoCash.get(borderoId);
    // Count fees as an expense unless the bank movement shows none taken.
    const includeFees = !(
      fees > 0 &&
      bling !== undefined &&
      bling === withoutFees
    );
    for (const part of list) {
      addAdjustment(
        part,
        "juros",
        part.direction,
        part.extra,
        "Juros e multas",
      );
      addAdjustment(
        part,
        "desconto",
        opposite(part.direction),
        part.discount,
        "Desconto",
      );
      if (includeFees)
        addAdjustment(part, "tarifa", "expense", part.fee, "Tarifa");
    }
    if (bling === undefined) continue;
    const difference = bling - (withoutFees - (includeFees ? fees : 0));
    if (difference) {
      differences++;
      addAdjustment(
        list[0],
        "diferenca",
        difference > 0 ? "income" : "expense",
        Math.abs(difference),
        "Diferença de baixa",
      );
    }
  }

  /* Movements no conta explains -------------------------------------- */
  const contaIds = new Set(snapshot.contas.map((c) => c.id));
  const loose = caixas.filter(
    (c) =>
      c.id &&
      c.data &&
      inYear(c.data) &&
      !usedDuplicatas.has(c.id) &&
      !fromBordero(c, (id) => parts.has(id)) &&
      !fromConta(c, (id) => contaIds.has(id)),
  );
  const transfers: Transfer[] = [];
  const paired = new Set<string>();
  for (const out of loose) {
    if (!out.transferencia || out.debCred !== "D" || out.data > now) continue;
    const into = loose.find(
      (c) =>
        c.transferencia &&
        c.debCred === "C" &&
        !paired.has(c.id) &&
        c.data === out.data &&
        c.valor === out.valor &&
        c.contaFinanceiraId !== out.contaFinanceiraId,
    );
    if (!into) continue;
    paired.add(out.id);
    paired.add(into.id);
    const from = resolveAccount(out.contaFinanceiraId);
    const to = resolveAccount(into.contaFinanceiraId);
    if (from !== to)
      transfers.push({
        id: uid(),
        from,
        to,
        amount: cents(out.valor),
        date: out.data,
        notes: out.descricao || out.observacoes || "Transferência do Bling",
      });
  }
  let movements = 0;
  for (const caixa of loose) {
    if (paired.has(caixa.id)) continue;
    if (caixa.data > now) {
      warnings.push(
        "Lançamento de caixa " + caixa.id + " tem data futura e foi ignorado.",
      );
      continue;
    }
    const amount = cents(caixa.valor);
    if (amount <= 0) continue;
    movements++;
    const direction: Direction = caixa.debCred === "C" ? "income" : "expense";
    const accountId = resolveAccount(caixa.contaFinanceiraId);
    makeEntry({
      key: "bling-api:caixa:" + caixa.id,
      direction,
      description:
        caixa.descricao || caixa.observacoes || "Lançamento de caixa do Bling",
      amount,
      competence: caixa.competencia || caixa.data,
      dueDate: caixa.data,
      categoryId: resolveCategory(
        caixa.transferencia
          ? "adj:" + direction + ":transferencia"
          : caixa.ajusteSaldo
            ? "adj:" + direction + ":ajuste"
            : direction + ":" + caixa.categoriaId,
      ),
      accountId,
      contactId: resolveContact(caixa.contatoId, direction),
      notes: [
        "Importado do extrato de caixa e bancos do Bling (lançamento " +
          caixa.id +
          ").",
        caixa.observacoes,
      ]
        .filter(Boolean)
        .join(" · "),
      payments: [
        { id: "bling-caixa-" + caixa.id, amount, date: caixa.data, accountId },
      ],
    });
  }
  // Every account with movements in the year takes part in the comparison.
  for (const caixa of caixas)
    if (caixa.data && inYear(caixa.data))
      resolveAccount(caixa.contaFinanceiraId, false);

  /* Replace the year in Maney ---------------------------------------- */
  const newKeys = new Set(entries.map((e) => e.importKey));
  const inScope = (e: Entry) =>
    inYear(e.competence) ||
    inYear(e.dueDate) ||
    e.payments.some((p) => inYear(p.date)) ||
    (!!e.importKey && newKeys.has(e.importKey));
  const kept = data.entries.filter((e) => !inScope(e));
  const removedEntries = data.entries.length - kept.length - replaced;

  let adjustedRecurrences = 0;
  const recurrences = data.recurrences.map((r) => {
    if (r.paused || r.dueDate > end || (r.endDate && r.endDate < start))
      return r;
    const step = r.frequency === "yearly" ? 12 : 1;
    let n = 0;
    let occursInYear = false;
    for (; n < 1200; n++) {
      const due = addMonths(r.dueDate, n * step);
      if (due > end) break;
      if (inYear(due) && (!r.endDate || due <= r.endDate)) occursInYear = true;
    }
    if (!occursInYear) return r;
    adjustedRecurrences++;
    const dueDate = addMonths(r.dueDate, n * step);
    if (r.endDate && r.endDate < dueDate) return { ...r, paused: true };
    return { ...r, dueDate, competence: addMonths(r.competence, n * step) };
  });

  const keptTransfers = data.transfers.filter((t) => !inYear(t.date));
  const removedTransfers = data.transfers.length - keptTransfers.length;

  let result: FinanceData = {
    ...data,
    contacts: [...data.contacts, ...newContacts],
    categories: [...data.categories, ...newCategories],
    accounts: [...data.accounts, ...newAccounts.values()],
    entries: [...kept, ...entries],
    recurrences,
    transfers: [...keptTransfers, ...transfers],
  };

  /* Opening balances ------------------------------------------------- */
  const balances: BlingBalanceTarget[] = [];
  const openings = new Map<string, number>();
  for (const [accountId, key] of balanceKeys) {
    const account = result.accounts.find((a) => a.id === accountId)!;
    const isNew = key.startsWith("bling:");
    const defaultBalance = isNew
      ? 0
      : accountBalance(data, accountId, previousEnd);
    const balance = choices.balances[key] ?? defaultBalance;
    balances.push({ key, name: account.name, isNew, balance, defaultBalance });
    let openingDate =
      account.openingDate < previousEnd ? account.openingDate : previousEnd;
    for (const entry of result.entries)
      for (const payment of entry.payments)
        if (payment.accountId === accountId && payment.date < openingDate)
          openingDate = payment.date;
    for (const transfer of result.transfers)
      if (
        (transfer.from === accountId || transfer.to === accountId) &&
        transfer.date < openingDate
      )
        openingDate = transfer.date;
    const zeroed: FinanceData = {
      ...result,
      accounts: result.accounts.map((a) =>
        a.id === accountId ? { ...a, opening: 0, openingDate } : a,
      ),
    };
    const opening = balance - accountBalance(zeroed, accountId, previousEnd);
    openings.set(accountId, balance);
    result = {
      ...result,
      accounts: result.accounts.map((a) =>
        a.id === accountId ? { ...a, opening, openingDate } : a,
      ),
    };
  }
  balances.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

  try {
    validateData(result);
  } catch (error) {
    errors.push(
      "O resultado não passou na validação do Maney: " +
        (error as Error).message,
    );
  }

  /* Reconciliation --------------------------------------------------- */
  const reconciliation: BlingReconciliation[] = [];
  for (const accountId of balanceKeys.keys()) {
    const row: BlingReconciliation = {
      key: accountId,
      name: result.accounts.find((a) => a.id === accountId)!.name,
      opening: openings.get(accountId) ?? 0,
      blingIn: 0,
      blingOut: 0,
      maneyIn: 0,
      maneyOut: 0,
    };
    for (const caixa of caixas)
      if (
        caixa.data &&
        inYear(caixa.data) &&
        accountIds.get(caixa.contaFinanceiraId) === accountId
      ) {
        if (caixa.debCred === "C") row.blingIn += cents(caixa.valor);
        else row.blingOut += cents(caixa.valor);
      }
    for (const entry of result.entries)
      for (const payment of entry.payments)
        if (payment.accountId === accountId && inYear(payment.date)) {
          if (entry.direction === "income") row.maneyIn += payment.amount;
          else row.maneyOut += payment.amount;
        }
    for (const transfer of result.transfers)
      if (!transfer.cancelled && inYear(transfer.date)) {
        if (transfer.to === accountId) row.maneyIn += transfer.amount;
        if (transfer.from === accountId) row.maneyOut += transfer.amount;
      }
    reconciliation.push(row);
  }
  reconciliation.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  for (const row of reconciliation) {
    const gap = row.maneyIn - row.maneyOut - (row.blingIn - row.blingOut);
    if (gap)
      warnings.push(
        "A movimentação de " +
          year +
          ' em "' +
          row.name +
          '" difere do extrato do Bling em ' +
          brl(gap) +
          ".",
      );
  }

  if (unidentified)
    warnings.push(
      unidentified +
        " baixa(s) de borderôs com vários pagamentos não puderam ser ligadas à conta.",
    );
  if (assumedSettlements)
    warnings.push(
      assumedSettlements +
        " conta(s) quitada(s) no Bling sem baixa registrada foram baixadas na data de vencimento.",
    );
  if (differences)
    warnings.push(
      differences +
        " baixa(s) tiveram diferença entre o borderô e o extrato do Bling; a diferença entrou em “Diferenças de baixa do Bling”, fora da DRE.",
    );
  if (snapshot.ignored.cancelled || snapshot.ignored.returned)
    warnings.push(
      [
        snapshot.ignored.cancelled &&
          snapshot.ignored.cancelled + " cancelada(s)",
        snapshot.ignored.returned &&
          snapshot.ignored.returned + " devolvida(s)",
      ]
        .filter(Boolean)
        .join(" e ") + " no Bling ficaram de fora.",
    );

  const byName = (a: BlingSourceItem, b: BlingSourceItem) =>
    a.name.localeCompare(b.name, "pt-BR");
  return {
    result,
    sources: {
      categories: Array.from(categorySources.values()).sort(byName),
      accounts: Array.from(accountSources.values()).sort(byName),
    },
    balances,
    errors,
    warnings,
    removed: {
      entries: removedEntries,
      transfers: removedTransfers,
      recurrences: adjustedRecurrences,
    },
    imported: {
      entries: entries.length,
      replaced,
      adjustments,
      movements,
      transfers: transfers.length,
    },
    created: {
      contacts: newContacts.length,
      categories: newCategories.length,
      accounts: newAccounts.size,
    },
    totals,
    reconciliation,
  };
}
