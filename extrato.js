// Extrato automático do C6 – PJ Gestão de Imóveis
// Roda algumas vezes por dia (GitHub Actions). Para cada empresa com conta no C6:
//   1. Lê o extrato dos últimos DIAS dias pela API (GET /v1/statement).
//   2. Cada movimentação vira, no máximo uma vez (campo extrato_id = "c6:<id do C6>"):
//      • já lançada à mão (mesmo valor, data perto, sem extrato_id) → só liga a movimentação a ela;
//      • entrada que bate com parcela a receber de contrato → dá baixa na parcela (igual ao botão "Receber");
//      • entrada que bate com o aluguel de um imóvel → lança a receita do aluguel no mês;
//      • saída que bate com despesa pendente (valor exato, vencimento perto) → marca a despesa como paga;
//      • o resto → lança como despesa paga / receita em "Geral", marcada "🏦 C6 · conferir" no app,
//        para alguém escolher o imóvel e a conta certa.
//   Imóvel com boleto do robô de cobrança em aberto no mês: espera ESPERAR_DIAS dias para o robô de
//   cobrança dar a baixa pelo boleto (evita receita em dobro). Depois disso, lança pelo extrato.
// A regra de "o que bate com o quê" é a mesma do botão "🏦 Conferir extrato" do app (bloco
// CONCILIAÇÃO COM EXTRATO do index.html).
//
// Variáveis de ambiente:
//   FIREBASE_SERVICE_ACCOUNT  JSON da conta de serviço do Firebase
//   EMPRESAS                  ex.: "Explorer,Mille Miglia,Overseas" (empresa sem credencial é pulada)
//   C6_AMBIENTE               producao (padrão aqui) ou sandbox; credenciais C6_PROD_<EMPRESA>_* (ver bancos/c6.js)
//   DIAS                      quantos dias para trás ler (padrão 7, máx. 90)
//   ESPERAR_DIAS              dias de espera quando há boleto em aberto (padrão 3)
//   LANCAR_OUTROS=0           não lança o que não bateu com nada (só dá baixa no que bateu)
//   IGNORAR                   gastos pessoais que não entram no app: palavras separadas por vírgula, procuradas na
//                             descrição do banco (ex.: "DEBITO DE CARTAO,SALAO"). Sem acento/maiúscula.
// Toda movimentação tratada fica anotada na coleção "extrato_c6" (id = "c6:<id do C6>"): se alguém apagar no app
// um lançamento feito pelo robô, ele não volta na rodada seguinte.
//   DRY_RUN=1                 só mostra o que faria, sem gravar nada

const fs = require("fs");
const path = require("path");

const TZ = "America/Sao_Paulo";
const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
const pad = n => String(n).padStart(2, "0");
const norm = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();

function hojeSP(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
function somarDias(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
const dias = (a, b) => Math.round((Date.parse(a + "T12:00:00Z") - Date.parse(b + "T12:00:00Z")) / 864e5);

// Os blocos de regras moram no index.html, para o app e os robôs fazerem igual.
function carregarBloco(nome, retorno) {
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const bloco = html.split(`// === ${nome} (início) ===`)[1].split(`// === ${nome} (fim) ===`)[0];
  return new Function("module", bloco + `\nreturn ${retorno};`)({});
}

// Resposta do C6 (GET /v1/statement) → movimentações no formato da conciliação.
//   { external_id, entry_date, amount: "3.78", title, description, operation_type: INCOMING|OUTGOING, transaction_type }
function lerExtratoC6(json) {
  const out = [];
  for (const e of json?.entries || []) {
    const v = Math.abs(Number(String(e.amount ?? "").replace(",", ".")));
    const data = String(e.entry_date || e.created_at || "").slice(0, 10);
    if (!e.external_id || !v || !/^\d{4}-\d{2}-\d{2}$/.test(data)) continue;
    const entrada = String(e.operation_type || "").toUpperCase() === "INCOMING";
    const desc = [e.title, e.description].map(s => String(s || "").trim()).filter(Boolean).join(" · ");
    out.push({ id: "c6:" + e.external_id, data, valor: entrada ? v : -v, desc, tipoC6: e.transaction_type || "" });
  }
  return out.sort((a, b) => a.data.localeCompare(b.data));
}

// Nome curto para a despesa que não bateu com nada.
function tipoDaSaida(t) {
  const d = norm(t.desc);
  if (/tarifa|\btar\b|anuidade|mensalidade (do )?pacote/.test(d)) return "Tarifa bancária";
  if (/\biof\b|juros|encargo/.test(d)) return "Juros e IOF (banco)";
  return t.desc.slice(0, 60) || "Saída no C6";
}

// Decide o que fazer com cada movimentação de UMA empresa. Não grava nada: só planeja.
function planejarExtrato({ transacoes, empresa, imoveis, receitas, despesas, parcelas = [], cobrancas = [],
  hoje, esperarDias = 3, lancarOutros = true, ignorar = [], vistos = new Set(), Conciliacao, Financeiro }) {
  const pessoais = ignorar.map(norm).filter(Boolean);
  const minha = norm(empresa);
  const empresaDoImovel = Object.fromEntries(imoveis.map(i => [i.nome, norm(i.empresa)]));
  // só fica de fora o que é claramente de OUTRA empresa (imóvel sem empresa no cadastro entra)
  const daEmpresa = (nomeImovel, emp) => {
    const e = norm(emp) || empresaDoImovel[nomeImovel] || "";
    return !e || e === minha;
  };
  const imoveisEmp = imoveis.filter(i => daEmpresa(i.nome, i.empresa));
  const despesasEmp = despesas.filter(d => daEmpresa(d.imovel, d.empresa));
  const receitasEmp = receitas.filter(r => daEmpresa(r.imovel, r.empresa));
  const parcelasPend = parcelas.filter(p => p.status === "pendente" && daEmpresa(p.imovel, p.empresa));

  const usados = new Set([...receitas, ...despesas].map(x => x.extrato_id).filter(Boolean));
  const ligados = new Set(); // receitas/despesas já ligadas nesta rodada
  const acoes = [];
  const pendentes = [];

  // 1. já lançadas / lançadas à mão
  for (const t of transacoes) {
    if (usados.has(t.id) || vistos.has(t.id)) { acoes.push({ acao: "ja", t }); continue; }
    const p = pessoais.find(w => norm(t.desc).includes(w));
    if (p) { acoes.push({ acao: "pessoal", t, rotulo: p }); continue; }
    // Data do lançamento: recebido_em/pago_em; quem marcou "Pago" à mão no app não tem essa data, então vale
    // o vencimento (despesa, até 10 dias) ou o mesmo mês (receita).
    const perto = x => {
      const d = x.recebido_em || x.pago_em;
      if (d) return Math.abs(dias(t.data, d)) <= 5;
      if (!x.ano || !x.mes) return false;
      if (x.dia_venc) return Math.abs(dias(t.data, `${x.ano}-${pad(x.mes)}-${pad(Math.min(28, Number(x.dia_venc) || 1))}`)) <= 10;
      return t.data.slice(0, 7) === `${x.ano}-${pad(x.mes)}`;
    };
    if (t.valor > 0) {
      const r = receitasEmp.find(r => !r.extrato_id && !ligados.has("r" + r.id) && Math.abs(r2(r.valor) - t.valor) <= 0.01 && perto(r));
      if (r) { ligados.add("r" + r.id); acoes.push({ acao: "ligar_receita", t, id: r.id, rotulo: `${r.imovel} ${pad(r.mes)}/${r.ano}` }); continue; }
    } else {
      const d = despesasEmp.find(d => !d.extrato_id && !ligados.has("d" + d.id) && d.status === "pago" && Math.abs(r2(d.valor) + t.valor) <= 0.01 && perto(d));
      if (d) { ligados.add("d" + d.id); acoes.push({ acao: "ligar_despesa", t, id: d.id, rotulo: `${d.tipo} · ${d.imovel}` }); continue; }
    }
    pendentes.push(t);
  }

  // 2. parcelas de contrato (valor exato, vencimento até 20 dias, uma só candidata mais perto)
  const usadasParc = new Set();
  const resto = [];
  for (const t of pendentes) {
    if (t.valor > 0) {
      const cands = parcelasPend.filter(p => !usadasParc.has(p.id) && Math.abs(r2(p.valor) - t.valor) <= 0.01 && Math.abs(dias(t.data, p.vencimento)) <= 20)
        .sort((a, b) => Math.abs(dias(t.data, a.vencimento)) - Math.abs(dias(t.data, b.vencimento)));
      const [a, b] = cands;
      if (a && (!b || Math.abs(dias(t.data, a.vencimento)) < Math.abs(dias(t.data, b.vencimento)))) {
        usadasParc.add(a.id);
        acoes.push({ acao: "parcela", t, id: a.id, rotulo: `${a.descricao} · ${a.imovel}${a.cliente_nome ? " (" + a.cliente_nome + ")" : ""}` });
        continue;
      }
    }
    resto.push(t);
  }

  // 3. aluguel do imóvel / despesa pendente (regra do "Conferir extrato")
  const linhas = Conciliacao.sugerir(resto, { imoveis: imoveisEmp, receitas: receitasEmp, despesas: despesasEmp });
  for (const l of linhas) {
    const t = resto.find(x => x.id === l.id);
    const [ano, mes] = t.data.split("-").map(Number);
    if (l.sugestao.startsWith("rec:")) {
      const imovel = l.sugestao.slice(4);
      const im = imoveisEmp.find(i => i.nome === imovel) || {};
      const boleto = cobrancas.find(c => c.imovelId === im.id && c.status === "aberto" && c.mes === mes && c.ano === ano);
      if (boleto && dias(hoje, t.data) < esperarDias) {
        acoes.push({ acao: "esperar", t, rotulo: `${imovel}: boleto ${pad(mes)}/${ano} em aberto, espero o robô de cobrança` });
        continue;
      }
      acoes.push({ acao: "aluguel", t, imovel, rotulo: `Aluguel ${pad(mes)}/${ano} · ${imovel}`,
        receita: { imovel, mes, ano, valor: t.valor, recebido_em: t.data, origem: "extrato_c6", categoria: "rec_aluguel", empresa, extrato_id: t.id } });
      continue;
    }
    if (l.sugestao.startsWith("desp:")) {
      const d = despesasEmp.find(x => x.id === l.sugestao.slice(5));
      const pago = -t.valor;
      const dados = { status: "pago", extrato_id: t.id, pago_em: t.data };
      if (Math.abs(Number(d.valor) - pago) > 0.01) { dados.valor = pago; dados.valor_previsto = Number(d.valor); }
      if (d.confirmar_valor) dados.confirmar_valor = false;
      acoes.push({ acao: "pagar_despesa", t, id: d.id, dados, rotulo: `${d.tipo} · ${d.imovel} ${pad(d.mes)}/${d.ano}` });
      continue;
    }
    if (!lancarOutros) { acoes.push({ acao: "sem_par", t }); continue; }
    const [, , dia] = t.data.split("-").map(Number);
    if (t.valor < 0) {
      const tipo = tipoDaSaida(t);
      acoes.push({ acao: "nova_despesa", t, rotulo: tipo, despesa: {
        imovel: "Geral", tipo, categoria: Financeiro.categoriaDespesa({ tipo }), mes, ano, dia_venc: dia, valor: -t.valor,
        status: "pago", pago_em: t.data, pago_por: "empresa", recorrente: false, confirmar_valor: false,
        origem: "extrato_c6", a_classificar: true, empresa, extrato_id: t.id, descricao_banco: t.desc } });
    } else {
      acoes.push({ acao: "nova_receita", t, rotulo: t.desc.slice(0, 60), receita: {
        imovel: "Geral", mes, ano, valor: t.valor, recebido_em: t.data, origem: "extrato_c6", categoria: "rec_outras",
        a_classificar: true, empresa, extrato_id: t.id, descricao_banco: t.desc } });
    }
  }
  return acoes;
}

const ROTULO = {
  ja: "já lançada", ligar_receita: "ligada à receita", ligar_despesa: "ligada à despesa paga", parcela: "baixa da parcela",
  aluguel: "aluguel recebido", pagar_despesa: "despesa paga", nova_despesa: "nova despesa (conferir)",
  nova_receita: "nova receita (conferir)", esperar: "esperando", sem_par: "sem par (não lançada)", pessoal: "pessoal, não entra",
};

async function main() {
  const dry = process.env.DRY_RUN === "1";
  if (!process.env.C6_AMBIENTE) process.env.C6_AMBIENTE = "producao";
  const { cliente, credenciais } = require("./bancos/c6.js");
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Falta o segredo FIREBASE_SERVICE_ACCOUNT.");
  const { lerContaServico, conferirProjeto } = require("./gerar-mes.js");
  const admin = require("firebase-admin");
  admin.initializeApp({ credential: admin.credential.cert(conferirProjeto(lerContaServico(process.env.FIREBASE_SERVICE_ACCOUNT))) });
  const db = admin.firestore();
  const Conciliacao = carregarBloco("CONCILIAÇÃO COM EXTRATO", "Conciliacao");
  const Financeiro = carregarBloco("FINANCEIRO", "Financeiro");

  const nDias = Math.min(90, Math.max(1, parseInt(process.env.DIAS || "7") || 7));
  const hoje = hojeSP(), inicio = somarDias(hoje, -nDias);
  const empresas = String(process.env.EMPRESAS || "Explorer,Mille Miglia,Overseas").split(",").map(s => s.trim()).filter(Boolean);
  console.log(`${dry ? "SIMULAÇÃO · " : ""}Extrato C6 de ${inicio} a ${hoje} · ${empresas.join(", ")}`);

  const col = async c => (await db.collection(c).get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const [imoveis, receitas, despesas, parcelas, contratos, cobrancas] =
    await Promise.all(["imoveis", "receitas", "despesas", "parcelas", "contratos", "cobrancas"].map(col));

  const vistos = new Set((await db.collection("extrato_c6").select().get()).docs.map(d => d.id));
  const erros = [];
  const total = {};
  for (const empresa of empresas) {
    console.log(`\n== ${empresa} ==`);
    const cred = credenciais(empresa);
    if (cred.faltam && cred.faltam.length === 4) { console.log("  – sem credenciais do C6 neste ambiente: pulei."); continue; }
    let transacoes;
    try {
      const c = cliente(empresa);
      const r = await c.chamar("GET", `/v1/statement/?start_date=${inicio}&end_date=${hoje}`);
      if (r.status === 403) throw new Error("o C6 negou o extrato (HTTP 403): a chave desta empresa não tem a permissão statement.read. Gere a chave de novo no C6 marcando Extrato.");
      if (r.status !== 200) throw new Error(`extrato respondeu HTTP ${r.status} ${String(r.text || "").slice(0, 300)}`);
      transacoes = lerExtratoC6(r.json);
      const extras = Object.keys(r.json || {}).filter(k => k !== "entries");
      if (extras.length) console.log(`  (o C6 mandou também: ${extras.join(", ")})`);
    } catch (e) { erros.push(empresa); console.log(`  ! ${e.message}`); if (e.detalhe) console.log("    ", JSON.stringify(e.detalhe)); continue; }
    console.log(`  ${transacoes.length} movimentação(ões)`);

    const acoes = planejarExtrato({ transacoes, empresa, imoveis, receitas, despesas, parcelas, cobrancas, hoje,
      esperarDias: parseInt(process.env.ESPERAR_DIAS || "3") || 3, lancarOutros: process.env.LANCAR_OUTROS !== "0",
      ignorar: String(process.env.IGNORAR || "").split(","), vistos, Conciliacao, Financeiro });

    const anotar = a => db.collection("extrato_c6").doc(a.t.id).set({ empresa, data: a.t.data, valor: a.t.valor, desc: a.t.desc,
      acao: a.acao, ref: a.id || a.rotulo || "", em: admin.firestore.FieldValue.serverTimestamp() });
    for (const a of acoes) {
      total[a.acao] = (total[a.acao] || 0) + 1;
      if (a.acao === "ja") continue;
      const sinal = a.t.valor > 0 ? "+" : "-";
      console.log(`  ${a.t.data} ${sinal}R$ ${Math.abs(a.t.valor).toFixed(2).padStart(10)}  ${a.t.desc.slice(0, 50).padEnd(50)} → ${ROTULO[a.acao]}${a.rotulo ? ": " + a.rotulo : ""}`);
      if (dry || a.acao === "esperar" || a.acao === "sem_par") continue;
      try {
        if (a.acao === "pessoal") { await anotar(a); continue; }
        if (a.acao === "ligar_receita") await db.collection("receitas").doc(a.id).update({ extrato_id: a.t.id });
        else if (a.acao === "ligar_despesa") await db.collection("despesas").doc(a.id).update({ extrato_id: a.t.id });
        else if (a.acao === "pagar_despesa") await db.collection("despesas").doc(a.id).update(a.dados);
        else if (a.acao === "aluguel" || a.acao === "nova_receita") { const x = a.receita; receitas.push({ ...x }); await db.collection("receitas").add(x); }
        else if (a.acao === "nova_despesa") { despesas.push({ ...a.despesa }); await db.collection("despesas").add(a.despesa); }
        else if (a.acao === "parcela") {
          const p = parcelas.find(x => x.id === a.id);
          const c = contratos.find(x => x.id === p.contrato_id);
          const b = Financeiro.baixaParcela(p, c, { data: a.t.data, valor: a.t.valor });
          for (const r of b.receitas) {
            const doc = r.categoria !== "rec_adm" && r.categoria !== "rec_1locacao" ? { ...r, extrato_id: a.t.id } : r;
            receitas.push({ ...doc });
            await db.collection("receitas").add(doc);
          }
          for (const d of b.despesas) await db.collection("despesas").add(d);
          await db.collection("parcelas").doc(p.id).update({ status: "pago", pago_em: a.t.data, valor_pago: a.t.valor });
          p.status = "pago";
        }
        await anotar(a);
      } catch (e) { erros.push(`${empresa} ${a.t.id}`); console.log(`    ! não gravou: ${e.message}`); }
    }
  }
  console.log(`\n${dry ? "Simulação (nada gravado): " : ""}` + Object.entries(total).map(([k, n]) => `${n} ${ROTULO[k]}`).join(", "));
  if (erros.length) { console.log(`${erros.length} problema(s), veja os "!" acima.`); process.exitCode = 1; }
}

module.exports = { lerExtratoC6, planejarExtrato, tipoDaSaida, carregarBloco };
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
