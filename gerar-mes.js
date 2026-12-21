// Robô do mês – Mille Miglia
// Roda todo dia (GitHub Actions) e garante que o mês atual e o próximo já tenham
// as despesas recorrentes lançadas (condomínio, IPTU, carnê leão...).
// É o mesmo que o botão "🔄 Gerar meses" do app faz, só que sozinho:
//   - pega as despesas marcadas como recorrentes e usa a mais recente de cada
//     imóvel + tipo como modelo (valor, dia do vencimento, quem paga);
//   - cria a despesa do mês como "pendente" e com "confirmar valor" ligado;
//   - nunca duplica: se já existe despesa daquele imóvel + tipo no mês, pula.
// Também cria as parcelas a receber dos contratos de locação (aba Contratos do app),
// com a mesma regra do botão "🔄 Gerar parcelas": id fixo contrato + mês, nunca duplica.
// A receita só entra quando o dinheiro cai (conferência do extrato ou "Receber" no app).
//
// Variáveis de ambiente:
//   FIREBASE_SERVICE_ACCOUNT  JSON da conta de serviço do Firebase (projeto mille-miglia-32367)
//   MESES_A_FRENTE            (opcional) quantos meses além do atual garantir (padrão 1)
//   DRY_RUN=1                 só mostra o que criaria, sem gravar nada

const TZ = "America/Sao_Paulo";

function mesAtualSP(now = new Date()) {
  const [ano, mes] = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit" })
    .format(now).split("-").map(Number);
  return { mes, ano };
}

function somarMes({ mes, ano }, n) {
  const t = ano * 12 + (mes - 1) + n;
  return { mes: (t % 12) + 1, ano: Math.floor(t / 12) };
}

// Modelo de cada imóvel + tipo: a despesa recorrente mais recente.
function modelosRecorrentes(despesas) {
  const base = {};
  for (const d of despesas) {
    if (!d.recorrente) continue;
    const k = `${d.imovel}||${d.tipo}`;
    const e = base[k];
    if (!e || d.ano > e.ano || (d.ano === e.ano && d.mes > e.mes)) base[k] = d;
  }
  return Object.values(base);
}

// Lista as despesas que faltam criar no mês/ano (mesma regra do botão do app).
function planejarMes(despesas, imoveis, { mes, ano }) {
  // imóvel apagado do app não gera mais despesa
  const existentes = new Set(imoveis.map(i => i.nome).concat(["Geral"]));
  const novas = [];
  for (const r of modelosRecorrentes(despesas)) {
    if (imoveis.length && !existentes.has(r.imovel)) continue;
    // o modelo não pode ser de um mês depois do alvo
    if (r.ano > ano || (r.ano === ano && r.mes >= mes)) continue;
    const existe = despesas.some(d => d.imovel === r.imovel && d.tipo === r.tipo && d.mes === mes && d.ano === ano);
    if (existe) continue;
    novas.push({
      imovel: r.imovel, tipo: r.tipo, mes, ano,
      dia_venc: Number(r.dia_venc) || 1,
      valor: Number(r.valor) || 0,
      status: "pendente",
      pago_por: r.pago_por || "proprietario",
      ...(r.categoria ? { categoria: r.categoria } : {}),
      recorrente: false,
      confirmar_valor: true,
      criado_por: "robo",
    });
  }
  return novas;
}

// As regras de parcelas moram no index.html (bloco FINANCEIRO), para o app e o robô fazerem igual.
function carregarFinanceiro() {
  const fs = require("fs"), path = require("path");
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const bloco = html.split("// === FINANCEIRO (início) ===")[1].split("// === FINANCEIRO (fim) ===")[0];
  return new Function("module", bloco + "\nreturn Financeiro;")({});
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

// A conta de serviço tem que ser do Firebase deste app. Em 2026-12 o segredo foi trocado pelo de outro
// projeto (Daytona) e os robôs passaram a ler um banco quase vazio sem dar erro nenhum.
const PROJETO = "mille-miglia-32367";
function conferirProjeto(conta) {
  const esperado = process.env.FIREBASE_PROJETO || PROJETO;
  if (conta.project_id !== esperado)
    throw new Error(`O segredo FIREBASE_SERVICE_ACCOUNT é do projeto Firebase "${conta.project_id}", mas este app usa "${esperado}". ` +
      `Baixe a chave em console.firebase.google.com › projeto ${esperado} › Configurações do projeto › Contas de serviço › Gerar nova chave privada, e cole o arquivo inteiro no segredo.`);
  return conta;
}

async function main() {
  const dry = process.env.DRY_RUN === "1";
  if (!process.env.FIREBASE_SERVICE_ACCOUNT) throw new Error("Falta o segredo FIREBASE_SERVICE_ACCOUNT.");
  const admin = require("firebase-admin");
  const conta = conferirProjeto(lerContaServico(process.env.FIREBASE_SERVICE_ACCOUNT));
  admin.initializeApp({ credential: admin.credential.cert(conta) });
  const db = admin.firestore();

  const [despSnap, imSnap] = await Promise.all([db.collection("despesas").get(), db.collection("imoveis").get()]);
  const despesas = despSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  const imoveis = imSnap.docs.map(d => ({ id: d.id, ...d.data() }));

  const aFrente = Math.max(0, parseInt(process.env.MESES_A_FRENTE ?? "1") || 0);
  const hoje = mesAtualSP();
  let total = 0;
  for (let i = 0; i <= aFrente; i++) {
    const alvo = somarMes(hoje, i);
    const novas = planejarMes(despesas, imoveis, alvo);
    console.log(`${String(alvo.mes).padStart(2, "0")}/${alvo.ano}: ${novas.length} despesa(s) a criar`);
    for (const n of novas) {
      console.log(`  • ${n.tipo} – ${n.imovel} – dia ${n.dia_venc} – R$ ${n.valor.toFixed(2)}`);
      if (!dry) await db.collection("despesas").add({ ...n, criado_em: admin.firestore.FieldValue.serverTimestamp() });
      despesas.push(n);
      total++;
    }
  }
  console.log(dry ? `Simulação: criaria ${total} despesa(s).` : `Pronto: ${total} despesa(s) criada(s).`);

  // Parcelas a receber dos contratos de locação
  const F = carregarFinanceiro();
  const [conSnap, parSnap] = await Promise.all([db.collection("contratos").get(), db.collection("parcelas").get()]);
  const contratos = conSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  const parcelas = parSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  let nParc = 0;
  for (let i = 0; i <= aFrente; i++) {
    const alvo = somarMes(hoje, i);
    const novas = F.planejarParcelas(contratos, parcelas, alvo);
    console.log(`${String(alvo.mes).padStart(2, "0")}/${alvo.ano}: ${novas.length} parcela(s) a receber a criar`);
    for (const { id, ...p } of novas) {
      console.log(`  • ${p.descricao} – ${p.imovel} – vence ${p.vencimento} – R$ ${p.valor.toFixed(2)}`);
      if (!dry) {
        try { await db.collection("parcelas").doc(id).create({ ...p, criado_por: "robo", criado_em: admin.firestore.FieldValue.serverTimestamp() }); }
        catch (e) { if (e.code !== 6) throw e; } // 6 = já existe (o app criou antes)
      }
      parcelas.push({ id, ...p });
      nParc++;
    }
  }
  console.log(dry ? `Simulação: criaria ${nParc} parcela(s).` : `Pronto: ${nParc} parcela(s) criada(s).`);
}

module.exports = { planejarMes, modelosRecorrentes, somarMes, lerContaServico, conferirProjeto, PROJETO };
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
