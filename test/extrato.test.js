const test = require("node:test");
const assert = require("node:assert");
const { lerExtratoC6, planejarExtrato, tipoDaSaida, carregarBloco } = require("../extrato.js");

const Conciliacao = carregarBloco("CONCILIAÇÃO COM EXTRATO", "Conciliacao");
const Financeiro = carregarBloco("FINANCEIRO", "Financeiro");

// formato real devolvido pelo C6 (sandbox, 2026-12-09)
const RESPOSTA = { entries: [
  { external_id: "101", created_at: "2026-12-05T08:05:02Z", entry_date: "2026-12-05", amount: "3500.00", title: "PIX RECEBIDO", description: "JOAO DA SILVA", operation_type: "INCOMING", transaction_type: "PIX" },
  { external_id: "102", entry_date: "2026-12-10", amount: "850.00", title: "PAGTO BOLETO", description: "CONDOMINIO ED SOL", operation_type: "OUTGOING", transaction_type: "BANK_SLIP" },
  { external_id: "103", entry_date: "2026-11-12", amount: "3.78", title: "TARIFA REG BOLETO", description: "Ref Registro de Boleto", operation_type: "OUTGOING", transaction_type: "OTHER" },
  { external_id: "104", entry_date: "2026-12-11", amount: "1200.00", title: "PIX ENVIADO", description: "FULANO PINTOR", operation_type: "OUTGOING", transaction_type: "PIX" },
] };

const base = () => ({
  empresa: "Explorer", hoje: "2026-12-14", Conciliacao, Financeiro,
  imoveis: [
    { id: "i1", nome: "Lorena", empresa: "Explorer", inquilino: "João da Silva", aluguel: 3500, status: "ativo" },
    { id: "i2", nome: "Paulista", empresa: "Explorer", inquilino: "Maria Souza", aluguel: 2800, status: "ativo" },
    { id: "i3", nome: "Outro", empresa: "Overseas", inquilino: "Pedro", aluguel: 1200, status: "ativo" },
  ],
  receitas: [],
  despesas: [
    { id: "d1", imovel: "Lorena", tipo: "Condomínio", mes: 12, ano: 2026, dia_venc: 10, valor: 850, status: "pendente" },
    { id: "d9", imovel: "Outro", tipo: "Pintura", mes: 12, ano: 2026, dia_venc: 11, valor: 1200, status: "pendente" },
  ],
});

const por = acoes => Object.fromEntries(acoes.map(a => [a.t.id, a]));

test("lê o extrato do C6: entrada positiva, saída negativa, id c6:", () => {
  const t = lerExtratoC6(RESPOSTA);
  assert.deepStrictEqual(t.map(x => [x.id, x.data, x.valor]), [
    ["c6:103", "2026-11-12", -3.78], ["c6:101", "2026-12-05", 3500], ["c6:102", "2026-12-10", -850], ["c6:104", "2026-12-11", -1200]]);
  assert.match(t[1].desc, /PIX RECEBIDO · JOAO DA SILVA/);
  assert.deepStrictEqual(lerExtratoC6({}), []);
});

test("aluguel, despesa paga e o resto vira lançamento a conferir", () => {
  const a = por(planejarExtrato({ ...base(), transacoes: lerExtratoC6(RESPOSTA) }));
  assert.strictEqual(a["c6:101"].acao, "aluguel");
  assert.deepStrictEqual(a["c6:101"].receita, { imovel: "Lorena", mes: 12, ano: 2026, valor: 3500, recebido_em: "2026-12-05",
    origem: "extrato_c6", categoria: "rec_aluguel", empresa: "Explorer", extrato_id: "c6:101" });
  assert.strictEqual(a["c6:102"].acao, "pagar_despesa");
  assert.deepStrictEqual(a["c6:102"].dados, { status: "pago", extrato_id: "c6:102", pago_em: "2026-12-10" });
  assert.strictEqual(a["c6:103"].acao, "nova_despesa");
  assert.strictEqual(a["c6:103"].despesa.tipo, "Tarifa bancária");
  assert.strictEqual(a["c6:103"].despesa.status, "pago");
  assert.strictEqual(a["c6:103"].despesa.a_classificar, true);
  // a despesa de R$ 1.200 é de imóvel da Overseas: não pode ser baixada pelo extrato da Explorer
  assert.strictEqual(a["c6:104"].acao, "nova_despesa");
  assert.strictEqual(a["c6:104"].despesa.imovel, "Geral");
});

test("não lança duas vezes: extrato_id já usado", () => {
  const b = base();
  b.receitas.push({ id: "r1", imovel: "Lorena", mes: 12, ano: 2026, valor: 3500, extrato_id: "c6:101" });
  const a = por(planejarExtrato({ ...b, transacoes: lerExtratoC6(RESPOSTA) }));
  assert.strictEqual(a["c6:101"].acao, "ja");
});

test("lançamento feito à mão (ou pelo boleto) só é ligado à movimentação", () => {
  const b = base();
  b.receitas.push({ id: "r1", imovel: "Lorena", mes: 12, ano: 2026, valor: 3500, recebido_em: "2026-12-06", origem: "cobranca" });
  b.despesas.push({ id: "d2", imovel: "Geral", tipo: "Pintor", mes: 12, ano: 2026, valor: 1200, status: "pago", pago_em: "2026-12-11" });
  const a = por(planejarExtrato({ ...b, transacoes: lerExtratoC6(RESPOSTA) }));
  assert.deepStrictEqual([a["c6:101"].acao, a["c6:101"].id], ["ligar_receita", "r1"]);
  assert.deepStrictEqual([a["c6:104"].acao, a["c6:104"].id], ["ligar_despesa", "d2"]);
});

test("boleto do robô em aberto: espera uns dias antes de lançar pelo extrato", () => {
  const b = base();
  b.cobrancas = [{ id: "i1_2026-12", imovelId: "i1", mes: 12, ano: 2026, status: "aberto" }];
  const t = lerExtratoC6(RESPOSTA);
  assert.strictEqual(por(planejarExtrato({ ...b, hoje: "2026-12-06", transacoes: t }))["c6:101"].acao, "esperar");
  assert.strictEqual(por(planejarExtrato({ ...b, hoje: "2026-12-14", transacoes: t }))["c6:101"].acao, "aluguel");
});

test("parcela de contrato tem prioridade e recebe a baixa", () => {
  const b = base();
  b.parcelas = [{ id: "c1_2026-12", contrato_id: "c1", imovel: "Lorena", valor: 3500, vencimento: "2026-12-05", status: "pendente", descricao: "Aluguel 12/2026" }];
  const a = por(planejarExtrato({ ...b, transacoes: lerExtratoC6(RESPOSTA) }));
  assert.deepStrictEqual([a["c6:101"].acao, a["c6:101"].id], ["parcela", "c1_2026-12"]);
});

test("LANCAR_OUTROS=0 não cria lançamento do que não bateu", () => {
  const a = por(planejarExtrato({ ...base(), lancarOutros: false, transacoes: lerExtratoC6(RESPOSTA) }));
  assert.strictEqual(a["c6:103"].acao, "sem_par");
  assert.strictEqual(a["c6:101"].acao, "aluguel");
});

test("nome curto da saída", () => {
  assert.strictEqual(tipoDaSaida({ desc: "TARIFA REG BOLETO · Ref Registro" }), "Tarifa bancária");
  assert.strictEqual(tipoDaSaida({ desc: "IOF ADICIONAL" }), "Juros e IOF (banco)");
  assert.strictEqual(tipoDaSaida({ desc: "PIX ENVIADO · FULANO" }), "PIX ENVIADO · FULANO");
});

test("marcado como pago à mão (sem data de pagamento) também é reconhecido, sem duplicar", () => {
  const b = base();
  b.receitas.push({ id: "r1", imovel: "Lorena", mes: 12, ano: 2026, valor: 3500 });
  b.despesas.push({ id: "d2", imovel: "Geral", tipo: "Pintor", mes: 12, ano: 2026, dia_venc: 5, valor: 1200, status: "pago" });
  const a = por(planejarExtrato({ ...b, transacoes: lerExtratoC6(RESPOSTA) }));
  assert.deepStrictEqual([a["c6:101"].acao, a["c6:101"].id], ["ligar_receita", "r1"]);
  assert.deepStrictEqual([a["c6:104"].acao, a["c6:104"].id], ["ligar_despesa", "d2"]);
  // vencimento longe demais: não liga
  b.despesas[2].dia_venc = 28; b.despesas[2].mes = 12;
  const a2 = por(planejarExtrato({ ...b, transacoes: lerExtratoC6(RESPOSTA) }));
  assert.strictEqual(a2["c6:104"].acao, "nova_despesa");
});

test("gastos pessoais ficam de fora e o que já foi tratado (mesmo apagado no app) não volta", () => {
  const extra = { entries: [...RESPOSTA.entries,
    { external_id: "105", entry_date: "2026-12-03", amount: "57.99", title: "DEBITO DE CARTAO", description: "DROGARIA", operation_type: "OUTGOING" },
    { external_id: "106", entry_date: "2026-12-03", amount: "18.00", title: "EST DEBITO DE CARTAO", description: "BARRACA", operation_type: "INCOMING" },
    { external_id: "107", entry_date: "2026-12-14", amount: "136.00", title: "Pix enviado para SALÃO ELAL", description: "TRANSF", operation_type: "OUTGOING" }] };
  const a = por(planejarExtrato({ ...base(), ignorar: ["DEBITO DE CARTAO", "SALAO"], vistos: new Set(["c6:104"]), transacoes: lerExtratoC6(extra) }));
  assert.deepStrictEqual(["c6:105", "c6:106", "c6:107"].map(k => a[k].acao), ["pessoal", "pessoal", "pessoal"]);
  assert.strictEqual(a["c6:104"].acao, "ja");
  assert.strictEqual(a["c6:103"].acao, "nova_despesa");
});
