// Relatórios por e-mail – PJ Gestão de Imóveis
// Substitui as funções do site Netlify "millemigliarelatorios", que pararam de funcionar
// quando o banco passou a exigir login (o Firestore respondia 403 desde 2026-11-03).
// Aqui o robô usa a conta de serviço do Firebase, como o Robô do mês, e não depende das regras.
//
//   TIPO=mensal    todo dia 15: resumo do mês anterior (receitas, impostos, custos e resultado líquido,
//                  também por imóvel),
//                  contas a pagar do mês atual e aluguéis em atraso.
//   TIPO=lembrete  todo dia: contas que vencem nos próximos dias ou já venceram (só manda se houver).
//
// Variáveis de ambiente:
//   FIREBASE_SERVICE_ACCOUNT  JSON da conta de serviço do Firebase
//   RESEND_API_KEY            chave do Resend (envio de e-mail). Sem domínio verificado no Resend, o e-mail
//                             só pode ir para o dono da conta: o robô manda só para ele e avisa no log.
//   RELATORIO_PARA            e-mail(s) de destino, separados por vírgula
//   RELATORIO_DE              (opcional) remetente, padrão "PJ Gestão de Imóveis <onboarding@resend.dev>"
//   MES / ANO                 (opcional, mensal) mês do resumo; padrão: mês anterior
//   DIAS_LEMBRETE             (opcional) quantos dias à frente o lembrete olha (padrão 3)
//   DRY_RUN=1                 só mostra o e-mail no log, sem enviar

const TZ = "America/Sao_Paulo";
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const pad = n => String(n).padStart(2, "0");
const r2 = n => Math.round(n * 100) / 100;
const brl = v => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function hojeSP(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
function somarDias(iso, n) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function ultimoDia(ano, mes) { return new Date(Date.UTC(ano, mes, 0)).getUTCDate(); }
const vencDespesa = d => `${d.ano}-${pad(d.mes)}-${pad(Math.min(Number(d.dia_venc) || 1, ultimoDia(d.ano, d.mes)))}`;
const fmtData = iso => iso.split("-").reverse().join("/");

function carregarFinanceiro() {
  const fs = require("fs"), path = require("path");
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const bloco = html.split("// === FINANCEIRO (início) ===")[1].split("// === FINANCEIRO (fim) ===")[0];
  return new Function("module", bloco + "\nreturn Financeiro;")({});
}

// Linha cujo 1º texto começa com dois espaços é detalhe (recuada, cinza); com grupos=true as outras ficam em negrito.
function tabela(cab, linhas, rodape, grupos = false) {
  const th = cab.map((c, i) => `<th style="text-align:${i ? "right" : "left"};padding:6px 8px;border-bottom:2px solid #1a3a2a;font-size:13px">${esc(c)}</th>`).join("");
  const tr = l => {
    const sub = String(l[0]).startsWith("  ");
    const extra = sub ? "color:#666;padding-left:24px;" : grupos ? "font-weight:bold;" : "";
    return `<tr>${l.map((c, i) => `<td style="text-align:${i ? "right" : "left"};padding:5px 8px;border-bottom:1px solid #e5e7eb;font-size:13px;${i && sub ? "color:#666;" : !i ? extra : grupos && !sub ? "font-weight:bold;" : ""}">${esc(sub && !i ? String(c).trim() : c)}</td>`).join("")}</tr>`;
  };
  const tf = rodape ? `<tr>${rodape.map((c, i) => `<td style="text-align:${i ? "right" : "left"};padding:6px 8px;font-weight:bold;font-size:13px">${esc(c)}</td>`).join("")}</tr>` : "";
  return `<table style="border-collapse:collapse;width:100%;margin:6px 0 18px">${th ? `<tr>${th}</tr>` : ""}${linhas.map(tr).join("")}${tf}</table>`;
}
const h2 = t => `<h2 style="font-size:16px;color:#1a3a2a;margin:22px 0 4px">${esc(t)}</h2>`;
const p = t => `<p style="font-size:13px;color:#555;margin:4px 0 12px">${t}</p>`;
const moldura = (titulo, corpo) => `<div style="font-family:Arial,Helvetica,sans-serif;max-width:680px;margin:auto;color:#222">
<h1 style="font-size:20px;color:#1a3a2a;margin:0 0 4px">${esc(titulo)}</h1>${corpo}
<p style="font-size:12px;color:#888;margin-top:28px">PJ Gestão de Imóveis · <a href="https://imoveisfinanceiro.netlify.app">abrir o app</a></p></div>`;

// Contas a pagar da empresa (fora as pagas pelo inquilino e o dinheiro de terceiros)
const aPagar = (F, despesas) => despesas.filter(d => d.status !== "pago" && F.despesaDaEmpresa(d));

function montarMensal({ F, receitas, despesas, parcelas, mes, ano, hoje }) {
  const doMes = x => x.ano === ano && x.mes === mes;
  const recMes = receitas.filter(r => doMes(r) && !F.ehTerceiros(r, false));
  const despMes = despesas.filter(d => doMes(d) && F.despesaDaEmpresa(d));
  const ehImposto = d => F.categoriaDespesa(d) === "desp_impostos";

  // Receitas, impostos e custos separados (mesmas regras da DRE do app).
  const dre = F.dre(receitas, despesas, { ano, mes });
  const t = dre.totais;
  const totRec = t.receitaBruta, totImp = t.impostos;
  const totCustos = r2(t.custos + t.operacionais + t.financeiro);
  const liquido = t.resultado;
  const totDesp = r2(totImp + totCustos);
  const comValor = l => l.filter(x => x.valor);
  const linhasRec = comValor(dre.receitaBruta).map(x => [`  ${x.nome}`, brl(x.valor)]);
  const linhasCus = comValor([...dre.custos, ...dre.operacionais, ...dre.financeiro]).map(x => [`  ${x.nome}`, brl(x.valor)]);
  const pagas = r2(despMes.filter(d => d.status === "pago").reduce((s, d) => s + Number(d.valor || 0), 0));

  const porImovel = {};
  const im = x => (porImovel[x.imovel || "Geral"] ??= { rec: 0, cus: 0, imp: 0 });
  for (const r of recMes) im(r).rec += Number(r.valor || 0);
  for (const d of despMes) im(d)[ehImposto(d) ? "imp" : "cus"] += Number(d.valor || 0);
  const linhasIm = Object.entries(porImovel).sort(([a], [b]) => a.localeCompare(b, "pt-BR"))
    .map(([nome, v]) => [nome, brl(v.rec), brl(v.cus), brl(v.imp), brl(v.rec - v.cus - v.imp)]);

  const [ha, hm] = hoje.split("-").map(Number);
  const pend = aPagar(F, despesas).filter(d => d.ano < ha || (d.ano === ha && d.mes <= hm))
    .map(d => ({ ...d, venc: vencDespesa(d) })).sort((a, b) => a.venc.localeCompare(b.venc));
  const totPend = r2(pend.reduce((s, d) => s + Number(d.valor || 0), 0));
  const inad = F.inadimplencia(parcelas, hoje);

  const nomeMes = `${MESES[mes - 1]} de ${ano}`;
  let corpo = p(`Resumo de <b>${nomeMes}</b> e o que está em aberto até hoje (${fmtData(hoje)}).`);
  corpo += h2(`Resultado de ${nomeMes}`);
  corpo += tabela(["", "Valor"], [
    ["Receitas", brl(totRec)], ...linhasRec,
    ["(−) Impostos", brl(totImp)],
    ["(−) Custos e despesas", brl(totCustos)], ...linhasCus,
  ], ["Resultado líquido", brl(liquido)], true);
  const margem = totRec > 0 ? `margem líquida ${String(r2(liquido / totRec * 100)).replace(".", ",")}% · ` : "";
  corpo += p(`${margem}dos ${brl(totDesp)} de impostos e custos, ${brl(pagas)} já foram pagos e ${brl(totDesp - pagas)} estão em aberto.`);
  corpo += h2("Por imóvel");
  corpo += linhasIm.length
    ? tabela(["Imóvel", "Receitas", "Custos", "Impostos", "Líquido"], linhasIm, ["Total", brl(totRec), brl(totCustos), brl(totImp), brl(liquido)])
    : p("Nenhum lançamento no mês.");
  corpo += h2(`Contas a pagar em aberto (${pend.length})`);
  corpo += pend.length
    ? tabela(["Conta", "Vencimento", "Valor"], pend.map(d => [`${d.tipo} – ${d.imovel}`, fmtData(d.venc) + (d.venc < hoje ? " ⚠ vencida" : ""), brl(d.valor)]), ["Total", "", brl(totPend)])
    : p("Nenhuma conta em aberto. 🎉");
  if (inad.lista.length) {
    corpo += h2(`Aluguéis em atraso (${inad.lista.length})`);
    corpo += tabela(["Parcela", "Atraso", "Valor"], inad.lista.map(x => [`${x.descricao || "Parcela"} – ${x.imovel || ""}`, `${x.atraso} dia(s)`, brl(x.valor)]), ["Total", "", brl(inad.total)]);
  }
  const assunto = `Relatório mensal – ${nomeMes} (resultado líquido ${brl(liquido)})`;
  return { assunto, html: moldura(`Relatório de ${nomeMes}`, corpo), log: `Relatório mensal – ${nomeMes}: ${recMes.length} receita(s), ${despMes.length} despesa(s) no mês, ${pend.length} conta(s) em aberto`,
    resumo: { totRec, totImp, totCustos, totDesp, liquido, pendentes: pend.length, atrasados: inad.lista.length } };
}

function montarLembrete({ F, despesas, parcelas, hoje, dias = 3 }) {
  const ate = somarDias(hoje, dias);
  const abertas = aPagar(F, despesas).map(d => ({ ...d, venc: vencDespesa(d) }));
  const vencidas = abertas.filter(d => d.venc < hoje).sort((a, b) => a.venc.localeCompare(b.venc));
  const proximas = abertas.filter(d => d.venc >= hoje && d.venc <= ate).sort((a, b) => a.venc.localeCompare(b.venc));
  const inad = F.inadimplencia(parcelas, hoje);
  if (!vencidas.length && !proximas.length && !inad.lista.length) return null;
  const linha = d => [`${d.tipo} – ${d.imovel}`, fmtData(d.venc) + (d.venc === hoje ? " (hoje)" : ""), brl(d.valor)];
  let corpo = "";
  if (proximas.length) corpo += h2(`Vencem até ${fmtData(ate)} (${proximas.length})`) + tabela(["Conta", "Vencimento", "Valor"], proximas.map(linha));
  if (vencidas.length) corpo += h2(`Já vencidas e não marcadas como pagas (${vencidas.length})`) + tabela(["Conta", "Vencimento", "Valor"], vencidas.map(linha));
  if (inad.lista.length) corpo += h2(`Aluguéis em atraso (${inad.lista.length})`) + tabela(["Parcela", "Atraso", "Valor"], inad.lista.map(x => [`${x.descricao || "Parcela"} – ${x.imovel || ""}`, `${x.atraso} dia(s)`, brl(x.valor)]));
  corpo += p("Se alguma já foi paga, marque como paga no app para sair deste lembrete.");
  const partes = [];
  if (proximas.length) partes.push(`${proximas.length} a vencer`);
  if (vencidas.length) partes.push(`${vencidas.length} vencida(s)`);
  if (inad.lista.length) partes.push(`${inad.lista.length} aluguel(is) em atraso`);
  return { assunto: `Lembrete de vencimentos – ${partes.join(", ")}`, html: moldura("Lembrete de vencimentos", corpo) };
}

async function enviar({ assunto, html }) {
  const para = (process.env.RELATORIO_PARA || "").split(/[,;\s]+/).filter(Boolean);
  if (!para.length) throw new Error("Falta o segredo RELATORIO_PARA (e-mail de destino).");
  if (!process.env.RESEND_API_KEY) throw new Error("Falta o segredo RESEND_API_KEY.");
  const de = process.env.RELATORIO_DE || "PJ Gestão de Imóveis <onboarding@resend.dev>";
  const mandar = async to => {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: de, to, subject: assunto, html }),
    });
    return { ok: r.ok, status: r.status, txt: await r.text() };
  };
  let r = await mandar(para);
  // Sem domínio verificado, o Resend só entrega para o e-mail do dono da conta (era assim no site antigo).
  // Em vez de não mandar para ninguém, manda só para ele e avisa no log.
  const dono = r.status === 403 && (r.txt.match(/own email address \(([^)\s]+@[^)\s]+)\)/) || [])[1];
  if (dono) {
    console.log(`Aviso: o Resend só deixa mandar para o e-mail do dono da conta, porque não há domínio verificado. ` +
      `Mandando só para ele. Para mandar para os outros destinatários, verifique um domínio em resend.com/domains e ponha um remetente desse domínio no segredo RELATORIO_DE.`);
    r = await mandar([dono]);
  }
  if (!r.ok) throw new Error(`Resend respondeu ${r.status}: ${r.txt}`);
  console.log(`E-mail enviado para ${dono ? 1 : para.length} destinatário(s).`);
}

// Aceita o JSON da conta de serviço mesmo colado em formato de tabela (nome<TAB>valor por linha),
// sem as chaves { } ou só com os valores — mesmo comportamento do DAYTONA (lib/daytona.mjs).
function lerContaServico(txt) {
  const t = String(txt || "").trim();
  const i = t.indexOf("{"), f = t.lastIndexOf("}");
  if (i >= 0 && f > i) { try { const j = JSON.parse(t.slice(i, f + 1)); if (j.private_key && j.client_email) return j; } catch {} }
  if (!t.startsWith("{")) { try { const j = JSON.parse("{" + t.replace(/^[{\s]+|[}\s,]+$/g, "") + "}"); if (j.private_key && j.client_email) return j; } catch (e) { console.log("Tentei completar com { }:", e.message); } }
  try {
    const j = {};
    for (const l of t.split(/\r?\n/).filter(x => x.trim())) {
      const m = l.match(/^\s*([A-Za-z0-9_]*)\s*\t\s*(".*")\s*,?\s*$/) || l.match(/^\s*()(".*")\s*,?\s*$/);
      if (!m) throw 0;
      j[m[1] || "type"] = JSON.parse(m[2]);
    }
    if (j.private_key && j.client_email) { console.log("Secret copiado em formato de tabela; montei o JSON."); return j; }
  } catch {}
  try {
    const v = t.split(/\r?\n/).map(l => l.trim().replace(/,$/, "")).filter(Boolean).map(l => JSON.parse(l));
    const k = ["type", "project_id", "private_key_id", "private_key", "client_email", "client_id", "auth_uri", "token_uri", "auth_provider_x509_cert_url", "client_x509_cert_url", "universe_domain"];
    if (v[0] === "service_account" && v.length >= 10) {
      const j = Object.fromEntries(k.map((n, i) => [n, v[i]]));
      if (String(j.private_key).includes("BEGIN PRIVATE KEY") && /@.*gserviceaccount\.com$/.test(j.client_email)) { console.log("Secret colado só com os valores; montei o JSON."); return j; }
    }
  } catch {}
  throw new Error("O segredo FIREBASE_SERVICE_ACCOUNT não é um JSON válido. Abra o arquivo baixado do Firebase no Bloco de Notas e cole o conteúdo inteiro, começando em { e terminando em }.");
}

async function main() {
  const tipo = (process.env.TIPO || "mensal").trim();
  const dry = process.env.DRY_RUN === "1";
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Falta o segredo FIREBASE_SERVICE_ACCOUNT.");
  const admin = require("firebase-admin");
  admin.initializeApp({ credential: admin.credential.cert(lerContaServico(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  const db = admin.firestore();
  const ler = async c => (await db.collection(c).get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const [receitas, despesas, parcelas] = await Promise.all([ler("receitas"), ler("despesas"), ler("parcelas")]);
  const F = carregarFinanceiro();
  const hoje = hojeSP();
  const tipos = l => [...new Set(l.map(x => `${typeof x.mes}/${typeof x.ano}`))].join(",");
  console.log(`DIAG projeto ${admin.app().options.credential.projectId}: receitas ${receitas.length} (${tipos(receitas)}), despesas ${despesas.length} (${tipos(despesas)}), parcelas ${parcelas.length}; ` +
    `meses com receita: ${[...new Set(receitas.map(r => `${r.ano}-${r.mes}`))].sort().slice(-6).join(" ")}`);

  let email;
  if (tipo === "mensal") {
    const [ha, hm] = hoje.split("-").map(Number);
    const ant = F.somarMes({ mes: hm, ano: ha }, -1);
    const mes = Number(process.env.MES) || ant.mes, ano = Number(process.env.ANO) || ant.ano;
    email = montarMensal({ F, receitas, despesas, parcelas, mes, ano, hoje });
  } else if (tipo === "lembrete") {
    email = montarLembrete({ F, despesas, parcelas, hoje, dias: Number(process.env.DIAS_LEMBRETE) || 3 });
    if (!email) { console.log("Nada vencendo nem atrasado. Nenhum e-mail enviado."); return; }
  } else throw new Error(`TIPO desconhecido: ${tipo}`);

  // O repositório é público e o log das Actions também: aqui não vão valores, só contagens.
  console.log(email.log || email.assunto);
  if (dry) { console.log("Simulação: e-mail não enviado."); return; }
  await enviar(email);
}

module.exports = { montarMensal, montarLembrete, vencDespesa, somarDias, carregarFinanceiro };
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
