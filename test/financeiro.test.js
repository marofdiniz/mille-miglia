const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
// o código mora dentro do index.html, entre os marcadores
const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const bloco = html.split("// === FINANCEIRO (início) ===")[1].split("// === FINANCEIRO (fim) ===")[0];
const F = new Function("module", bloco + "\nreturn Financeiro;")({});

const proprio = { id: "c1", tipo: "locacao", imovel: "Lorena", aluguel: 3000, dia_vencimento: 31, inicio: "2026-11", terceiros: false };
const terceiro = { id: "c2", tipo: "locacao", imovel: "Apto 12", aluguel: 2000, encargos: 500, dia_vencimento: 10, inicio: "2026-11",
  terceiros: true, proprietario_id: "p1", taxa_adm_pct: 10, taxa_1a_pct: 50, dia_repasse: 15 };
const venda = { id: "v1", tipo: "venda", imovel: "Casa", valor_venda: 500000, comissao_pct: 6, parcelas: 3, primeiro_venc: "2026-11-20", corretor_id: "k1", corretor_pct: 30 };

test("categoria de lançamentos antigos sai do tipo", () => {
  assert.strictEqual(F.categoriaDespesa({ tipo: "Condomínio" }), "desp_imovel");
  assert.strictEqual(F.categoriaDespesa({ tipo: "Carnê Leão" }), "desp_impostos");
  assert.strictEqual(F.categoriaDespesa({ tipo: "Consórcio" }), "desp_financeiro");
  assert.strictEqual(F.categoriaDespesa({ tipo: "Algo novo" }), "desp_outras");
  assert.strictEqual(F.categoriaDespesa({ tipo: "Condomínio", categoria: "desp_fixas" }), "desp_fixas");
  assert.strictEqual(F.categoriaReceita({ valor: 10 }), "rec_aluguel");
});

test("parcelas de aluguel do mês, sem duplicar e respeitando o início", () => {
  const n = F.planejarParcelas([proprio, terceiro], [], { mes: 11, ano: 2026 });
  assert.deepStrictEqual(n.map(p => [p.id, p.valor, p.vencimento]), [["c1_2026-11", 3000, "2026-11-30"], ["c2_2026-11", 2500, "2026-11-10"]]);
  assert.strictEqual(F.planejarParcelas([proprio], n, { mes: 11, ano: 2026 }).length, 0);
  assert.strictEqual(F.planejarParcelas([proprio], [], { mes: 10, ano: 2026 }).length, 0);
  assert.strictEqual(F.planejarParcelas([{ ...proprio, fim: "2026-11" }], [], { mes: 12, ano: 2026 }).length, 0);
});

test("comissão de venda parcelada fecha no centavo", () => {
  const p = F.parcelasVenda(venda);
  assert.strictEqual(p.length, 3);
  assert.strictEqual(Math.round(p.reduce((s, x) => s + x.valor, 0) * 100), 3000000);
  assert.deepStrictEqual(p.map(x => x.vencimento), ["2026-11-20", "2026-12-20", "2027-01-20"]);
});

test("baixa de imóvel próprio vira receita de aluguel", () => {
  const [p] = F.planejarParcelas([proprio], [], { mes: 11, ano: 2026 });
  const b = F.baixaParcela(p, proprio, { data: "2026-11-30", valor: 3000 });
  assert.deepStrictEqual(b.receitas.map(r => [r.categoria, r.valor]), [["rec_aluguel", 3000]]);
  assert.strictEqual(b.despesas.length, 0);
});

test("baixa de imóvel de terceiro separa taxa e repasse", () => {
  const [, p1] = F.planejarParcelas([proprio, terceiro], [], { mes: 11, ano: 2026 });
  // 1º mês: taxa da 1ª locação (50% do aluguel), não a de administração
  const b1 = F.baixaParcela(p1, terceiro, { data: "2026-11-10", valor: 2500 });
  assert.deepStrictEqual(b1.receitas.map(r => [r.categoria, r.valor]), [["ter_recebido", 2500], ["rec_1locacao", 1000]]);
  assert.deepStrictEqual(b1.despesas.map(d => [d.categoria, d.valor, d.dia_venc, d.mes]), [["ter_repasse", 1500, 15, 11]]);
  // mês seguinte: 10% de administração só sobre o aluguel; pagou depois do dia do repasse → repasse no mês seguinte
  const [p2] = F.planejarParcelas([terceiro], [], { mes: 12, ano: 2026 });
  const b2 = F.baixaParcela(p2, terceiro, { data: "2026-12-20", valor: 2500 });
  assert.deepStrictEqual(b2.receitas.map(r => [r.categoria, r.valor]), [["ter_recebido", 2500], ["rec_adm", 200]]);
  assert.deepStrictEqual(b2.despesas.map(d => [d.valor, d.mes, d.ano]), [[2300, 1, 2027]]);

  const receitas = [...b1.receitas, ...b2.receitas], despesas = [{ ...b1.despesas[0], status: "pago" }, b2.despesas[0]];
  assert.deepStrictEqual(F.contaTerceiros(receitas, despesas), { entradas: 5000, taxas: 1200, repassado: 1500, aRepassar: 2300, saldo: 2300 });
  const ex = F.extratoProprietario({ proprietarioId: "p1", receitas, despesas, ano: 2026, mes: 11 });
  assert.deepStrictEqual(ex.totais, { recebido: 2500, taxas: 1000, repasse: 1500, repassado: 1500, aRepassar: 0 });
});

test("venda gera comissão do corretor a pagar", () => {
  const [p] = F.parcelasVenda(venda);
  const b = F.baixaParcela(p, venda, { data: "2026-11-20", valor: p.valor });
  assert.deepStrictEqual(b.receitas.map(r => [r.categoria, r.valor]), [["rec_venda", 10000]]);
  assert.deepStrictEqual(b.despesas.map(d => [d.categoria, d.valor, d.corretor_id]), [["desp_corretor", 3000, "k1"]]);
  const c = F.comissoes([b.despesas[0]], [{ id: "k1", nome: "Ana" }]);
  assert.deepStrictEqual(c.map(x => [x.nome, x.aPagar, x.pago]), [["Ana", 3000, 0]]);
});

test("DRE deixa de fora dinheiro de terceiros e o que o inquilino paga", () => {
  const receitas = [
    { ano: 2026, mes: 11, valor: 3000 },
    { ano: 2026, mes: 11, valor: 2500, categoria: "ter_recebido", terceiros: true },
    { ano: 2026, mes: 11, valor: 250, categoria: "rec_adm", retida: true },
    { ano: 2026, mes: 11, valor: 10000, categoria: "rec_venda" },
  ];
  const despesas = [
    { ano: 2026, mes: 11, valor: 600, tipo: "Carnê Leão", status: "pago" },
    { ano: 2026, mes: 11, valor: 3000, tipo: "Comissão de corretor", categoria: "desp_corretor", status: "pendente" },
    { ano: 2026, mes: 11, valor: 800, tipo: "Condomínio", status: "pago" },
    { ano: 2026, mes: 11, valor: 900, tipo: "Condomínio", pago_por: "inquilino", status: "pendente" },
    { ano: 2026, mes: 11, valor: 2250, categoria: "ter_repasse", terceiros: true, status: "pendente" },
  ];
  const r = F.dre(receitas, despesas, { ano: 2026, mes: 11 });
  assert.strictEqual(r.totais.receitaBruta, 13250);
  assert.strictEqual(r.totais.impostos, 600);
  assert.strictEqual(r.totais.custos, 3000);
  assert.strictEqual(r.totais.operacionais, 800);
  assert.strictEqual(r.totais.resultado, 8850);
  assert.deepStrictEqual(r.receitaPorNat, { locacao: 3250, venda: 10000, outras: 0 });

  const fc = F.fluxoCaixa({ receitas, despesas, parcelas: [{ ano: 2026, mes: 11, valor: 1000, status: "pendente" }], ano: 2026 })[10];
  assert.deepStrictEqual([fc.entrou, fc.saiu, fc.aEntrar, fc.aSair], [13250, 1400, 1000, 3000]);
});

test("inadimplência por faixa de atraso", () => {
  const ps = [
    { id: "a", status: "pendente", vencimento: "2026-11-01", valor: 100 },
    { id: "b", status: "pendente", vencimento: "2026-08-01", valor: 200 },
    { id: "c", status: "pago", vencimento: "2026-08-01", valor: 999 },
    { id: "d", status: "pendente", vencimento: "2026-12-01", valor: 999 },
  ];
  const r = F.inadimplencia(ps, "2026-11-06");
  assert.deepStrictEqual(r.lista.map(p => [p.id, p.atraso]), [["b", 97], ["a", 5]]);
  assert.strictEqual(r.total, 300);
  assert.strictEqual(r.faixas.find(f => f.faixa === "mais de 90 dias").valor, 200);
});

test("receita lançada à mão é reconhecida na parcela", () => {
  const [p] = F.planejarParcelas([proprio], [], { mes: 11, ano: 2026 });
  assert.ok(F.receitaJaLancada(p, [{ id: "r1", imovel: "Lorena", mes: 11, ano: 2026, valor: 3000, origem: "extrato" }]));
  assert.strictEqual(F.receitaJaLancada(p, [{ id: "r1", imovel: "Lorena", mes: 10, ano: 2026, valor: 3000 }]), null);
});

test("contratos a partir dos imóveis alugados", () => {
  const im = [
    { nome: "Lorena", status: "ativo", inquilino: "João", aluguel: 3000, dia_vencimento: 5, empresa: "Explorer" },
    { nome: "Vago", status: "vago", aluguel: 1000 },
    { nome: "Paulista", status: "ativo", inquilino: "Maria", aluguel: 4000 },
  ];
  const c = F.contratosDosImoveis(im, [{ tipo: "locacao", imovel: "Paulista" }], { mes: 11, ano: 2026 });
  assert.deepStrictEqual(c.map(x => [x.imovel, x.cliente_nome, x.aluguel, x.inicio]), [["Lorena", "João", 3000, "2026-11"]]);
});

test("aluguéis separados das outras despesas: faturamento, impostos, receita sem cond/IPTU e lucro", () => {
  const imoveis = [
    { nome: "Lorena" }, { nome: "Cordoba " }, { nome: "Paulista - Ouro Verde" }, { nome: "Vila Amalfi APT 44" },
    { nome: "LA CASA" }, { nome: "Do It - Faria Lima" }, { nome: "Stellar Itaim", grupo: "aluguel" }, { nome: "ARCH VILA MARIANA", grupo: "outros" },
  ];
  assert.deepStrictEqual(imoveis.map(F.grupoImovel), ["aluguel", "aluguel", "aluguel", "aluguel", "obra", "outros", "aluguel", "outros"]);
  const p = { mes: 12, ano: 2026 };
  const receitas = [
    { ...p, imovel: "Lorena", valor: 5370 },
    { ...p, imovel: "Cordoba", valor: 4000 },
    { ...p, imovel: "Lorena", valor: 999, terceiros: true },
    { mes: 11, ano: 2026, imovel: "Lorena", valor: 5370 },
  ];
  const despesas = [
    { ...p, imovel: "Lorena", tipo: "Condomínio", valor: 800 },
    { ...p, imovel: "Lorena", tipo: "IPTU", valor: 200 },
    { ...p, imovel: "Lorena", tipo: "Carnê Leão", valor: 500 },
    { ...p, imovel: "Lorena", tipo: "Manutenção", valor: 100 },
    { ...p, imovel: "Cordoba", tipo: "Condomínio", valor: 300, pago_por: "inquilino" },
    { ...p, imovel: "LA CASA", tipo: "Obra", valor: 10000 },
    { ...p, imovel: "", tipo: "Consórcio", valor: 1500 },
    { ...p, imovel: "Custos Diversos", tipo: "Financiamento carro", valor: 2000 },
  ];
  const r = F.alugueisEOutros(imoveis, receitas, despesas, p);
  const lorena = r.porImovel.find(x => x.nome === "Lorena");
  assert.deepStrictEqual([lorena.faturamento, lorena.impostos, lorena.condIptu, lorena.receita, lorena.outrosCustos, lorena.lucro], [5370, 500, 1000, 3870, 100, 3770]);
  assert.strictEqual(r.porImovel.find(x => x.nome === "Cordoba ").lucro, 4000);
  assert.strictEqual(r.total.faturamento, 9370);
  assert.strictEqual(r.total.lucro, 7770);
  assert.strictEqual(r.totalOutras, 3500);
  assert.strictEqual(r.totalObras, 10000);
  assert.deepStrictEqual(r.outros.map(g => g.nome), ["Custos Diversos", "Sem imóvel"]);
  assert.strictEqual(r.resultado, 7770 - 3500);
  assert.strictEqual(F.alugueisEOutros(imoveis, receitas, despesas, { ano: 2026 }).total.faturamento, 14740);
});

test("páginas por empresa: só despesa paga conta, pendente vira a pagar, obra fica fora do lucro", () => {
  const imoveis = [
    { nome: "Lorena", empresa: "Mille Miglia" }, { nome: "Paulista - Ouro Verde", empresa: "Explorer" },
    { nome: "LA CASA", empresa: "milha" }, { nome: "Apto da família", empresa: "PF", grupo: "outros" },
  ];
  const p = { mes: 12, ano: 2026 };
  const receitas = [{ ...p, imovel: "Lorena", valor: 5370 }, { ...p, imovel: "Paulista - Ouro Verde", valor: 4000 }];
  const despesas = [
    { ...p, imovel: "Lorena", tipo: "Condomínio", valor: 800, status: "pago" },
    { ...p, imovel: "Lorena", tipo: "IPTU", valor: 200, status: "pendente" },
    { ...p, imovel: "LA CASA", tipo: "Obra", valor: 10000, status: "pago" },
    { ...p, imovel: "LA CASA", tipo: "Obra", valor: 1000000, status: "pendente" },
    { ...p, imovel: "Geral", tipo: "Consórcio Embracon", valor: 1500, status: "pago", empresa: "Explorer" },
    { ...p, imovel: "Apto da família", tipo: "Condomínio", valor: 900, status: "pago" },
  ];
  const r = F.porEmpresa(imoveis, receitas, despesas, p);
  assert.deepStrictEqual(r.slice(0, 3).map(e => e.nome), ["Mille Miglia", "Explorer", "Pessoa Física"]);
  const mm = r.find(e => e.nome === "Mille Miglia");
  assert.deepStrictEqual([mm.receita, mm.despesa, mm.lucro, mm.aPagar, mm.obras, mm.obrasAPagar], [5370, 800, 4570, 200, 10000, 1000000]);
  assert.deepStrictEqual(mm.imoveis.map(i => i.nome), ["Lorena"]);
  const ex = r.find(e => e.nome === "Explorer");
  assert.deepStrictEqual([ex.receita, ex.despesa, ex.lucro], [4000, 1500, 2500]);
  assert.deepStrictEqual(ex.geral.map(g => g.nome), ["Geral"]);
  assert.strictEqual(r.find(e => e.nome === "Pessoa Física").despesa, 900);

  const o = F.obras(imoveis, despesas, p);
  assert.deepStrictEqual(o.map(x => [x.nome, x.empresa, x.gasto, x.aPagar, x.gastoTotal]), [["LA CASA", "Mille Miglia", 10000, 1000000, 10000]]);

  const c = F.consorcios(imoveis, [...despesas, { ...p, imovel: "Consórcio Embracon", tipo: "Parcela", valor: 700, status: "pendente" }], p);
  assert.deepStrictEqual([c.pago, c.aPagar], [1500, 700]);
  assert.deepStrictEqual(c.porEmpresa, [{ nome: "Explorer", valor: 1500 }]);
});

test("condomínio e IPTU que o inquilino paga (marcado no imóvel) não descontam do aluguel", () => {
  const im = [{ nome: "Paulista - Ouro Verde", condominio_pago_por: "inquilino", iptu_pago_por: "inquilino" }, { nome: "Lorena", condominio_pago_por: "proprietario" }];
  assert.strictEqual(F.custoDoInquilino({ imovel: "Paulista - Ouro Verde", tipo: "Condomínio" }, im), true);
  assert.strictEqual(F.custoDoInquilino({ imovel: "Paulista - Ouro Verde", tipo: "IPTU 2026" }, im), true);
  assert.strictEqual(F.custoDoInquilino({ imovel: "Paulista - Ouro Verde", tipo: "Manutenção" }, im), false);
  assert.strictEqual(F.custoDoInquilino({ imovel: "Lorena", tipo: "Condomínio" }, im), false);
  assert.strictEqual(F.custoDoInquilino({ imovel: "Lorena", tipo: "Condomínio", pago_por: "inquilino" }, im), true);
});

test("conferir planilha: cria o que falta, ajusta valor, junta duplicados, aponta o que sobra e acha o imóvel pelo nome", () => {
  const imoveis = [{ nome: "Vila Amalfi APT 44" }, { nome: "Lorena" }, { nome: "ARCH VILA MARIANA" }, { nome: "Kesington" }, { nome: "Kesington Park" }];
  assert.strictEqual(F.acharImovel("Vila Amalfi 44", imoveis), "Vila Amalfi APT 44");
  assert.strictEqual(F.acharImovel("Arch", imoveis), "ARCH VILA MARIANA");
  assert.strictEqual(F.acharImovel("Kesington Park", imoveis), "Kesington Park");
  assert.strictEqual(F.categoriaTipo("(-) Luz (déb. Autom)"), "Luz");
  const linhas = [
    { ano: 2026, mes: 11, imovel: "Lorena", tipo: "Aluguel", natureza: "receita", valor: 5000, empresa: "Mille Miglia" },
    { ano: 2026, mes: 11, imovel: "Lorena", tipo: "Condomínio", natureza: "despesa", valor: 1996.21, empresa: "Mille Miglia" },
    { ano: 2026, mes: 11, imovel: "Lorena", tipo: "Internet", natureza: "despesa", valor: 104.9, empresa: "Mille Miglia" },
    { ano: 2026, mes: 11, imovel: "Vila Amalfi 44", tipo: "IPTU", natureza: "despesa", valor: 832.48, empresa: "Mille Miglia" },
    { ano: 2026, mes: 11, imovel: "Veículos", tipo: "Financiamento", natureza: "despesa", valor: 6063.03, empresa: "Pessoa Física" },
  ];
  const receitas = [{ id: "r1", ano: 2026, mes: 11, imovel: "Lorena", valor: 5000, empresa: "Mille Miglia" }];
  const despesas = [
    { id: "d1", ano: 2026, mes: 11, imovel: "Lorena", tipo: "Condomínio", valor: 1900, status: "pago" },
    { id: "d2", ano: 2026, mes: 11, imovel: "Lorena", tipo: "Internet", valor: 52.45, status: "pago" },
    { id: "d3", ano: 2026, mes: 11, imovel: "Lorena", tipo: "Internet", valor: 52.45, status: "pago" },
    { id: "d4", ano: 2026, mes: 11, imovel: "Lorena", tipo: "Seguro incêndio", valor: 999999, status: "pendente" },
    { id: "d5", ano: 2026, mes: 11, imovel: "Vila Amalfi APT 44", tipo: "IPTU 2026", valor: 832.48, status: "pendente", empresa: "Mille Miglia" },
    { id: "d6", ano: 2026, mes: 10, imovel: "Lorena", tipo: "Seguro", valor: 50, status: "pago" },
  ];
  const r = F.conferirPlanilha(linhas, imoveis, receitas, despesas);
  const por = k => r.acoes.filter(a => a.acao === k);
  assert.deepStrictEqual(por("criar").map(a => [a.imovel, a.cat]), [["Veículos", "Financiamento"]]);
  assert.deepStrictEqual(por("ajustar").map(a => [a.cat, a.valorApp, a.valor, a.existentes.length]), [["Condomínio", 1900, 1996.21, 1], ["Internet", 104.9, 104.9, 2]]);
  assert.deepStrictEqual(por("sobra").map(a => a.existentes[0].id), ["d4"]); // outubro não está na planilha: fica de fora
  assert.deepStrictEqual(por("detalhe").map(a => a.existentes[0].id), ["d5"]); // pendente → pago
  assert.deepStrictEqual(por("igual").map(a => a.cat), ["Aluguel"]);
  assert.deepStrictEqual(r.semImovel, ["Veículos"]);
});
