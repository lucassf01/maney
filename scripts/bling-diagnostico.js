// Diagnóstico da sincronização com o Bling.
// Cole no console do navegador (F12 → Console) com o Maney aberto em
// Configurações, depois de "Buscar dados" no Bling. Só lê dados: não altera
// nada no Bling nem no Maney, e não inclui nomes, descrições ou documentos.
// O resultado é copiado para a área de transferência.
(async () => {
  const get = async (path, query = {}) => {
    const response = await fetch(
      "/api/bling/request?" + new URLSearchParams({ path, ...query }),
      { headers: { "X-Maney-Workspace": "1" } },
    );
    return { status: response.status, body: await response.json() };
  };
  const shape = (value) =>
    value && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value).map(([k, v]) => [
            k,
            v && typeof v === "object" ? shape(v) : typeof v,
          ]),
        )
      : typeof value;
  const pick = (row) => ({
    id: row.id,
    debCred: row.debCred,
    valor: row.valor,
    data: row.data,
    situacao: row.situacao,
    origem: row.origem,
    contaFinanceira: row.contaFinanceira && row.contaFinanceira.id,
  });

  const snapshot = JSON.parse(
    sessionStorage.getItem("maney-bling-snapshot") || "null",
  );
  const out = { snapshot: !!snapshot };

  const list = await get("caixas", {
    dataInicial: "2026-01-01",
    dataFinal: "2026-12-31",
    situacao: "R",
    situacaoConciliacao: 3,
    pagina: 1,
  });
  const rows = (list.body && list.body.data) || [];
  out.listaStatus = list.status;
  out.listaFormato = shape(rows[0]);
  out.listaExemplos = rows.slice(0, 6).map(pick);

  if (rows[0]) {
    const detail = await get("caixas/" + rows[0].id);
    out.detalheStatus = detail.status;
    out.detalheFormato = shape(detail.body);
    const d = (detail.body && detail.body.data) || detail.body || {};
    out.detalheOrigem = {
      origem: d.origem,
      transferencia: d.transferencia,
      saldo: d.saldo,
      tipoLancamento: d.tipoLancamento,
      parcela: d.parcela,
      conciliacaoMovimentacao: d.conciliacaoMovimentacao,
    };
  }

  if (snapshot) {
    const borderoIds = Object.keys(snapshot.borderos).map(Number);
    const contaIds = new Set(snapshot.contas.map((c) => c.id));
    out.totais = {
      contas: snapshot.contas.length,
      borderos: borderoIds.length,
      caixas: snapshot.caixas.length,
    };
    out.caixasPorOrigem = snapshot.caixas.reduce((acc, c) => {
      const key = (c.origemTipo || "(vazio)") + " / " + c.debCred;
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});
    out.origemIdEhBordero = snapshot.caixas.filter(
      (c) => snapshot.borderos[c.origemId],
    ).length;
    out.origemIdEhConta = snapshot.caixas.filter((c) =>
      contaIds.has(c.origemId),
    ).length;
    const sample = borderoIds.slice(0, 3).map((id) => {
      const b = snapshot.borderos[id];
      const conta = snapshot.contas.find((c) => c.borderos.includes(id));
      return {
        bordero: id,
        data: b.data,
        portador: b.portadorId,
        pagamentos: b.pagamentos.map((p) => ({
          valorPago: p.valorPago,
          juros: p.juros,
          desconto: p.desconto,
          acrescimo: p.acrescimo,
          tarifa: p.tarifa,
        })),
        conta: conta && {
          id: conta.id,
          kind: conta.kind,
          valor: conta.valor,
          situacao: conta.situacao,
          portador: conta.portadorId,
        },
        caixasMesmoDia: snapshot.caixas
          .filter((c) => c.data === b.data)
          .slice(0, 8)
          .map((c) => ({
            id: c.id,
            debCred: c.debCred,
            valor: c.valor,
            conta: c.contaFinanceiraId,
            origem: c.origemTipo + ":" + c.origemId,
          })),
      };
    });
    out.borderosExemplo = sample;
    const raw = borderoIds[0] && (await get("borderos/" + borderoIds[0]));
    if (raw) out.borderoFormato = shape(raw.body);
  }

  const text = JSON.stringify(out, null, 2);
  try {
    copy(text);
    console.log("Diagnóstico copiado. Cole na conversa.");
  } catch {
    console.log(text);
  }
  return out;
})();
