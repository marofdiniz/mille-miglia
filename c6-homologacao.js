// Roda, no SANDBOX do C6, os testes do "Roteiro de Testes - C6 Developers v3.0" de todos os produtos:
//   auth (AT_01), agendamento (AP_01..06), boleto (B_01..08), checkout (C_01..04), extrato (E_01..02),
//   pix (P_01..06), recebiveis (TR_01..02), pixauto (PA_01..04), bolepix (BP_01..06).
// PRODUTOS="todos" ou lista separada por vírgula. EMPRESAS = credenciais do sandbox (C6_<EMPRESA>_*).
// Imprime, para cada empresa, o resultado em JSON entre ===HOMOLOGACAO=== e ===FIM===, para preencher o roteiro.
// O access_token sai mascarado (o log do GitHub deste repositório é público). Nada aqui roda em produção.
const crypto = require("node:crypto");
const { cliente } = require("./bancos/c6.js");

const ymd = d => d.toISOString().slice(0, 10);
const rfc = d => d.toISOString().replace(/\.\d+Z$/, "Z");
const dias = n => new Date(Date.now() + n * 864e5);
const espera = ms => new Promise(r => setTimeout(r, ms));
const mascara = t => (t ? `${String(t).slice(0, 12)}...(omitido)` : t);
const txid = (n = 30) => crypto.randomBytes(32).toString("hex").replace(/[^a-z0-9]/gi, "").slice(0, n);
const ref26 = () => crypto.randomBytes(20).toString("hex").toUpperCase().slice(0, 26);

// Caminhos (ajustáveis por variável de ambiente, caso o C6 mude a versão).
const P = {
  pix: process.env.C6_PIX_BASE || "/v2/pix",
  boleto: process.env.C6_BOLETO_BASE || "/v1/bank_slips",
  bolepix: "/v2/bank_slips",
  checkout: process.env.C6_CHECKOUT_BASE || "/v1/checkouts",
  webhooks: process.env.C6_WEBHOOKS_BASE || "/v1/webhooks",
  agenda: process.env.C6_AGENDA_BASE || "/v1/schedule_payments",
  extrato: "/v1/statement",
  saldo: "/v1/statement/balance",
  c6pay: process.env.C6_C6PAY_BASE || "/v1/c6pay/statement",
};
const WEBHOOK = process.env.WEBHOOK_URL || "https://imoveisfinanceiro.netlify.app/.netlify/functions/c6-webhook";

// Dados fictícios de teste (sandbox).
const PAGADOR = { nome: "Pagador Teste", cpf: "12345678909" };
const END = { address: "Av. Paulista, 1000", neighborhood: "Bela Vista", city: "Sao Paulo", state: "SP", zip_code: "01310100" };
// Código de barras de um boleto do sandbox (para o decode do agendamento); os outros itens são chaves Pix fictícias.
const CODBARRAS_TESTE = process.env.C6_CODBARRAS_TESTE || "33697163700000010000000072258440010544999213";

async function homologar(empresa, produtos) {
  const c = cliente(empresa);
  if (c.ambiente !== "sandbox") throw new Error("Homologação só no sandbox.");
  const out = { empresa, testes: [] };
  const inicio = new Date().toISOString();
  const quer = p => produtos.includes("todos") || produtos.includes(p);
  const anota = (id, nome, r, corpo) => {
    const t = { id, nome, metodo: r.metodo, caminho: r.caminho, enviado: r.enviado, status: r.status,
      corpo: corpo !== undefined ? corpo : (r.json ?? (r.text || "(sem conteúdo)")) };
    out.testes.push(t);
    console.log(`  ${id} ${nome}: HTTP ${r.status}${r.status >= 400 ? " " + String(r.text || "").replace(/\s+/g, " ").slice(0, 400) : ""}`);
    return r;
  };
  const chama = async (metodo, caminho, corpo, extra = {}) => {
    // Tenta de novo (até 3x) quando o sandbox cai (tempo esgotado, 502, 503).
    let r;
    for (let i = 0; i < 3; i++) {
      try { r = { ...(await c.chamar(metodo, caminho, corpo, { headers: { Accept: "*/*", ...extra } })), metodo, caminho, enviado: corpo }; }
      catch (e) { r = { status: "ERRO", text: e.message, metodo, caminho, enviado: corpo }; }
      if (![502, 503, 504, "ERRO"].includes(r.status)) break;
      await espera(10000);
    }
    return r;
  };
  // Logo depois de criar, o C6 às vezes responde 422 até o título registrar; tenta por até 5 min.
  const insiste = async fn => {
    let r;
    for (let i = 0; i < 14; i++) {
      r = await fn();
      const pendente = r.status === 422 || (r.status === 400 && /pend[êe]ncia/i.test(r.text || ""));
      if (!pendente) return r;
      console.log("    (422, registrando; nova tentativa em 30s)");
      await espera(30000);
    }
    return r;
  };
  const pdf = r => (r.status === 200 && /pdf/i.test(r.headers?.["content-type"] || "")
    ? `PDF retornado (Content-Type: ${r.headers["content-type"]}, ${r.bytes.length} bytes)` : undefined);

  // ---------- AT_01 ----------
  const tok = await c.token();
  anota("AT_01", "Geração do token de sessão", { status: 200, metodo: "POST", caminho: "/v1/auth/" },
    { access_token: mascara(tok.access_token), expires_in: tok.expires_in, token_type: "Bearer", scope: tok.scope });
  // Sem C6_<EMPRESA>_PIX_CHAVE usa a chave de teste do sandbox do C6 (a cobrança com vencimento exige chave cadastrada).
  const chave = c.pixChave || "teste@c6bank.com";

  // ---------- EXTRATO ----------
  if (quer("extrato")) {
    anota("E_01", "Consulta de saldo", await chama("GET", P.saldo));
    anota("E_02", "Consulta de extrato", await chama("GET", `${P.extrato}/?start_date=${ymd(dias(-29))}&end_date=${ymd(new Date())}`));
  }

  // ---------- RECEBÍVEIS (C6 Pay) ----------
  if (quer("recebiveis")) {
    const q = `?page=1&size=10&start_date=${ymd(dias(-29))}&end_date=${ymd(new Date())}`;
    anota("TR_01", "Consulta de recebíveis", await chama("GET", `${P.c6pay}/receivables${q}`));
    anota("TR_02", "Consulta de transações", await chama("GET", `${P.c6pay}/transactions${q}`));
  }

  // ---------- BOLETO (v1) ----------
  if (quer("boleto")) {
    const base = (extra = {}) => ({
      external_reference_id: ref26().slice(0, 10), amount: 10.0, due_date: ymd(dias(10)),
      payer: { name: PAGADOR.nome, tax_id: PAGADOR.cpf, address: { street: "Av. Paulista", number: 1000, complement: "",
        city: END.city, state: END.state, zip_code: END.zip_code } },
      ...extra,
    });
    const b1 = anota("B_01", "Emissão de boleto simples", await chama("POST", `${P.boleto}/`, base()));
    anota("B_02", "Emissão de boleto com juros e multa", await chama("POST", `${P.boleto}/`, base({
      interest: { type: "P", value: 1.0, dead_line: 1 }, fine: { type: "P", value: 2.0, dead_line: 1 } })));
    anota("B_03", "Emissão de boleto com desconto", await chama("POST", `${P.boleto}/`, base({
      discount: { discount_type: "V", first: { value: 1.0, dead_line: 5 } } })));
    const id = b1.json?.id;
    if (id) {
      anota("B_04", "Alteração de dados do boleto", await insiste(() => chama("PUT", `${P.boleto}/${id}`, { amount: 12.5, due_date: ymd(dias(15)) })));
      anota("B_05", "Consulta de boleto", await chama("GET", `${P.boleto}/${id}`));
      const r6 = await chama("GET", `${P.boleto}/${id}/pdf`);
      anota("B_06", "Geração do PDF do boleto", r6, pdf(r6));
    }
    anota("B_07", "Cadastro do webhook de boleto", await chama("POST", `${P.webhooks}/`, { url: WEBHOOK, service: "BANK_SLIP" }));
    if (id) anota("B_08", "Baixa/cancelamento de boleto", await insiste(() => chama("PUT", `${P.boleto}/${id}/cancel`)));
  }

  // ---------- CHECKOUT ----------
  if (quer("checkout")) {
    anota("C_04", "Cadastro de webhook (checkout)", await chama("POST", `${P.webhooks}/`, { url: WEBHOOK, service: "CHECKOUT" }));
    const r1 = anota("C_01", "Criação de checkout (link de pagamento)", await chama("POST", `${P.checkout}/`, {
      amount: 10.0, description: "Homologacao PJ Gestao de Imoveis", external_reference_id: ref26().slice(0, 10),
      payer: { name: PAGADOR.nome, tax_id: PAGADOR.cpf, email: "pagador.teste@example.com", phone_number: "11999999999",
        address: { street: "Av. Paulista", number: 1000, complement: "", city: END.city, state: END.state, zip_code: END.zip_code } },
      payment: { card: { type: "CREDIT", installments: 1, authenticate: "NOT_REQUIRED", capture: true } },
      redirect_url: "https://imoveisfinanceiro.netlify.app/",
    }));
    const id = r1.json?.id;
    if (id) {
      anota("C_02", "Consulta de checkout", await chama("GET", `${P.checkout}/${id}`));
      anota("C_03", "Cancelamento de checkout", await chama("PUT", `${P.checkout}/${id}/cancel`));
    }
  }

  // ---------- AGENDAMENTO DE PAGAMENTOS ----------
  if (quer("agendamento")) {
    const r1 = anota("AP_01", "Enviar grupo de pagamentos para decode", await chama("POST", `${P.agenda}/decode`, {
      items: [{ amount: 10.0, content: CODBARRAS_TESTE }, { amount: 11.0, content: "pagador.teste@example.com" },
        { amount: 12.0, content: crypto.randomUUID() }, { amount: 13.0, content: "12345678909" }] }));
    anota("AP_02", "Consultar DDA (boletos pendentes)", await chama("GET", `${P.agenda}/query`));
    const g = r1.json?.group_id || r1.json?.id;
    if (g) {
      await espera(5000);
      const r3 = anota("AP_03", "Obter itens do grupo", await insiste(() => chama("GET", `${P.agenda}/${g}/items`)));
      const itens = (r3.json?.items || r3.json?.content || (Array.isArray(r3.json) ? r3.json : [])).map(i => i.id).filter(Boolean);
      if (itens.length > 2) anota("AP_04", "Remover lista de pagamentos do grupo", await chama("DELETE", `${P.agenda}/${g}/items`, itens.slice(1, 3).map(id => ({ id }))));
      if (itens.length) anota("AP_05", "Remover pagamento específico do grupo", await chama("DELETE", `${P.agenda}/${g}/items/${itens[0]}`));
      anota("AP_06", "Enviar grupo para aprovação", await chama("POST", `${P.agenda}/submit`, { group_id: g, uploader_name: "PJ Gestao de Imoveis" }));
    }
  }

  // ---------- PIX ----------
  if (quer("pix")) {
    const devedor = { cpf: PAGADOR.cpf, nome: PAGADOR.nome };
    const cob = extra => ({ calendario: { expiracao: 3600 }, devedor, valor: { original: "10.00" }, chave,
      solicitacaoPagador: "Homologacao PJ Gestao de Imoveis", ...extra });
    const t1 = txid();
    anota("P_01_01", "Criar cobrança imediata com txid", await chama("PUT", `${P.pix}/cob/${t1}`, cob()));
    const r2 = anota("P_01_02", "Criar cobrança imediata sem txid", await chama("POST", `${P.pix}/cob`, cob()));
    anota("P_01_03", "Revisar cobrança imediata", await chama("PATCH", `${P.pix}/cob/${t1}`, { valor: { original: "12.50" } }));
    anota("P_01_04", "Consultar cobrança imediata", await chama("GET", `${P.pix}/cob/${t1}`));
    const per = `inicio=${encodeURIComponent(rfc(dias(-2)))}&fim=${encodeURIComponent(rfc(dias(1)))}`;
    anota("P_01_05", "Consultar lista de cobranças imediatas", await chama("GET", `${P.pix}/cob?${per}`));

    const cobv = (t, extra) => ({ calendario: { dataDeVencimento: ymd(dias(10)), validadeAposVencimento: 30 },
      devedor: { ...devedor, logradouro: END.address, cidade: END.city, uf: END.state, cep: END.zip_code },
      valor: { original: "10.00" }, chave, solicitacaoPagador: "Homologacao PJ Gestao de Imoveis", ...extra });
    const t2 = txid();
    anota("P_02_01", "Criar cobrança com vencimento com txid", await chama("PUT", `${P.pix}/cobv/${t2}`, cobv(t2)));
    anota("P_02_02", "Revisar cobrança com vencimento", await chama("PATCH", `${P.pix}/cobv/${t2}`, { valor: { original: "12.50" } }));
    anota("P_02_03", "Consultar cobrança com vencimento", await chama("GET", `${P.pix}/cobv/${t2}`));
    anota("P_02_04", "Consultar lista de cobranças com vencimento", await chama("GET", `${P.pix}/cobv?${per}`));

    const lote = String(Date.now()).slice(-9);
    const ta = txid(), tb = txid();
    anota("P_03_01", "Criar lote de cobranças com vencimento", await chama("PUT", `${P.pix}/lotecobv/${lote}`, {
      descricao: "Lote homologacao PJ Gestao de Imoveis", cobsv: [{ ...cobv(), txid: ta }, { ...cobv(), txid: tb }] }));
    await espera(5000);
    anota("P_03_02", "Revisar cobranças dentro do lote", await chama("PATCH", `${P.pix}/lotecobv/${lote}`, {
      cobsv: [{ txid: ta, valor: { original: "12.50" } }] }));
    anota("P_03_03", "Consultar lote específico", await chama("GET", `${P.pix}/lotecobv/${lote}`));
    anota("P_03_04", "Consultar lista de lotes", await chama("GET", `${P.pix}/lotecobv?${per}`));

    const l1 = anota("P_04_01", "Criar location do payload", await chama("POST", `${P.pix}/loc`, { tipoCob: "cob" }));
    anota("P_04_02", "Consultar locations cadastradas", await chama("GET", `${P.pix}/loc?${per}`));
    const locId = l1.json?.id;
    if (locId) {
      anota("P_04_03", "Recuperar location específica", await chama("GET", `${P.pix}/loc/${locId}`));
      // Para desvincular, a location precisa estar ligada a uma cobrança.
      await chama("PUT", `${P.pix}/cob/${txid()}`, cob({ loc: { id: locId } }));
      anota("P_04_04", "Desvincular cobrança de uma location", await chama("DELETE", `${P.pix}/loc/${locId}/txid`));
    }

    const rec = anota("P_05_02", "Consultar lista de Pix recebidos", await chama("GET", `${P.pix}/pix?${per.replace(encodeURIComponent(rfc(dias(-2))), encodeURIComponent(rfc(dias(-4))))}`));
    const e2e = process.env.C6_E2EID_TESTE || (rec.json?.pix || [])[0]?.endToEndId;
    if (e2e) {
      anota("P_05_01", "Consultar Pix recebido específico", await chama("GET", `${P.pix}/pix/${e2e}`));
      const dev = `D${Date.now()}`;
      anota("P_05_03", "Solicitar devolução", await chama("PUT", `${P.pix}/pix/${e2e}/devolucao/${dev}`, { valor: "0.01" }));
      anota("P_05_04", "Consultar devolução", await chama("GET", `${P.pix}/pix/${e2e}/devolucao/${dev}`));
    } else console.log("  (sem Pix recebido no período: P_05_01, P_05_03 e P_05_04 precisam de um Pix pago)");

    if (chave) {
      anota("P_06_01", "Cadastrar webhook Pix", await chama("PUT", `${P.pix}/webhook/${chave}`, { webhookUrl: WEBHOOK }));
      anota("P_06_02", "Consultar webhook", await chama("GET", `${P.pix}/webhook/${chave}`));
      anota("P_06_03", "Excluir webhook", await chama("DELETE", `${P.pix}/webhook/${chave}`));
    }
    out.pix = { chave: chave ? "cadastrada" : "faltando", txid_cob: t1, txid_cobv: t2, loc: locId, txid_sem: r2.json?.txid };
  }

  // ---------- PIX AUTOMÁTICO ----------
  if (quer("pixauto")) {
    const devedor = { cpf: PAGADOR.cpf, nome: PAGADOR.nome };
    const recBase = extra => ({
      vinculo: { objeto: "Aluguel", contrato: `CT${Date.now()}`, devedor },
      calendario: { dataInicial: ymd(dias(30)), periodicidade: "MENSAL" },
      valor: { valorRec: "10.00" }, politicaRetentativa: "NAO_PERMITE", ...extra,
    });
    const webhookrec = async (id, nome) => {
      return anota(id, nome, await chama("PUT", `${P.pix}/webhookrec`, { webhookUrl: WEBHOOK }));
    };
    // Jornada 1
    const r1 = anota("PA_01_01", "Jornada 1 – criar recorrência (POST /rec)", await chama("POST", `${P.pix}/rec`, recBase()));
    const rec = r => r.json?.data || r.json || {};
    const idRec1 = rec(r1).idRec;
    if (idRec1) {
      const s = anota("PA_01_02", "Jornada 1 – solicitar confirmação (POST /solicrec)", await chama("POST", `${P.pix}/solicrec`, {
        idRec: idRec1, calendario: { dataExpiracaoSolicitacao: rfc(dias(5)) },
        destinatario: { cpf: PAGADOR.cpf, conta: "12345678", ispbParticipante: "31872495", agencia: "0001" } }));
      const idS = (s.json?.data || s.json || {}).idSolicRec;
      if (idS) anota("PA_01_03", "Jornada 1 – consultar solicitação", await chama("GET", `${P.pix}/solicrec/${idS}`));
    }
    // Jornada 2
    const lr2 = anota("PA_02_01", "Jornada 2 – criar location da recorrência", await chama("POST", `${P.pix}/locrec`));
    const r2 = anota("PA_02_02", "Jornada 2 – criar recorrência com loc", await chama("POST", `${P.pix}/rec`, recBase({ loc: rec(lr2).id })));
    await webhookrec("PA_02_03", "Jornada 2 – configurar webhook de recorrência");
    if (rec(r2).idRec) anota("PA_02_04", "Jornada 2 – consultar recorrência", await chama("GET", `${P.pix}/rec/${rec(r2).idRec}`));
    // Jornada 3: ativação junto com cobrança imediata
    const t3 = txid();
    await chama("PUT", `${P.pix}/cob/${t3}`, { calendario: { expiracao: 3600 }, devedor, valor: { original: "10.00" }, chave });
    const lr3 = anota("PA_03_01", "Jornada 3 – criar location da recorrência", await chama("POST", `${P.pix}/locrec`));
    const r3 = anota("PA_03_02", "Jornada 3 – recorrência vinculada à cobrança imediata", await chama("POST", `${P.pix}/rec`,
      recBase({ loc: rec(lr3).id, ativacao: { dadosJornada: { txid: t3 } } })));
    await webhookrec("PA_03_03", "Jornada 3 – configurar webhook de recorrência");
    if (rec(r3).idRec) anota("PA_03_04", "Jornada 3 – consultar recorrência com txid", await chama("GET", `${P.pix}/rec/${rec(r3).idRec}?txid=${t3}`));
    // Jornada 4: ativação com cobrança com vencimento + gestão (alteração/cancelamento)
    const t4 = txid();
    await chama("PUT", `${P.pix}/cobv/${t4}`, { calendario: { dataDeVencimento: ymd(dias(10)), validadeAposVencimento: 30 },
      devedor: { ...devedor, logradouro: END.address, cidade: END.city, uf: END.state, cep: END.zip_code }, valor: { original: "10.00" }, chave });
    const lr4 = anota("PA_04_01", "Jornada 4 – criar location da recorrência", await chama("POST", `${P.pix}/locrec`));
    const r4 = anota("PA_04_02", "Jornada 4 – recorrência vinculada à cobrança com vencimento", await chama("POST", `${P.pix}/rec`,
      recBase({ loc: rec(lr4).id, ativacao: { dadosJornada: { txid: t4 } } })));
    await webhookrec("PA_04_03", "Jornada 4 – configurar webhook de recorrência");
    if (rec(r4).idRec) {
      r4.json = rec(r4);
      anota("PA_04_04", "Jornada 4 – consultar recorrência com txid", await chama("GET", `${P.pix}/rec/${r4.json.idRec}?txid=${t4}`));
      anota("PA_04_05", "Jornada 4 – cancelar recorrência (gestão)", await chama("PATCH", `${P.pix}/rec/${r4.json.idRec}`, { status: "CANCELADA" }));
    }
  }

  // ---------- BOLEPIX ----------
  if (quer("bolepix")) {
    const venc = ymd(dias(10));
    const corpo = { amount: 10.0, due_date: venc, description: `Homologacao PJ Gestao de Imoveis - ${empresa}`,
      payer: { name: PAGADOR.nome, tax_id: PAGADOR.cpf, address: END },
      payment_method: { bank_slip: { billing_scheme: "21" }, ...(chave ? { pix: { key: chave, type: "EVP" } } : {}) } };
    const r1 = anota("BP_01_01", "Criar cobrança com sucesso", await chama("POST", P.bolepix, corpo));
    const ref = r1.json?.external_reference_id;
    if (ref) {
      anota("BP_03", "Consultar cobrança", await chama("GET", `${P.bolepix}/${ref}`));
      const r4 = await chama("GET", `${P.bolepix}/${ref}/pdf`);
      anota("BP_04", "Consultar PDF", r4, pdf(r4));
      anota("BP_06", "Listar cobranças", await chama("GET", `${P.bolepix}?due_date_from=${ymd(new Date())}&due_date_to=${venc}&size=5`));
      anota("BP_02", "Atualizar cobrança", await insiste(() => chama("PATCH", `${P.bolepix}/${ref}`,
        { amount: 12.5, description: `Homologacao PJ Gestao de Imoveis - ${empresa} (alterada)` })));
      anota("BP_05", "Cancelar cobrança (baixa)", await insiste(() => chama("PUT", `${P.bolepix}/${ref}/cancel`)));
      anota("BP_03", "Consultar cobrança depois da baixa", await chama("GET", `${P.bolepix}/${ref}`));
    }
  }
  // Eventos recebidos no webhook (C_0501/C_0502 e notificações de Pix/boleto), se o endereço deixar listar.
  if (process.env.WEBHOOK_URL && process.env.LER_WEBHOOK !== "0") {
    await espera(60000);
    try {
      const r = await fetch(`${WEBHOOK}?eventos=1`);
      const ev = r.ok ? await r.json() : [];
      out.webhook = ev.filter(e => e.recebido_em >= inicio);
      console.log(`  Webhook: ${out.webhook.length} evento(s) recebido(s) nesta rodada`);
    } catch (e) { console.log(`  Webhook: não consegui ler os eventos (${e.message})`); }
  }
  return out;
}

async function main() {
  const empresas = String(process.env.EMPRESAS || "Homolog").split(",").map(s => s.trim()).filter(Boolean);
  const produtos = String(process.env.PRODUTOS || "todos").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
  for (const e of empresas) {
    console.log(`\n== ${e} ==`);
    let r;
    try { r = await homologar(e, produtos); }
    catch (err) { r = { empresa: e, erro: err.message, detalhe: err.detalhe }; console.log(`  ✗ ${err.message}`); }
    console.log("===HOMOLOGACAO===");
    console.log(JSON.stringify(r));
    console.log("===FIM===");
  }
}
if (require.main === module) main().catch(e => { console.error(e.message || e); process.exit(1); });
