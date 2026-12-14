// Teste de conexão com a API do C6, sem gerar nada.
// Para cada empresa: faz o login (mTLS + client_credentials), mostra as permissões (escopos)
// da chave e consulta o extrato dos últimos 7 dias, só para ver se a chamada passa.
// Com BOLETO_TESTE=1 (só no sandbox), também emite um boleto de R$ 10, consulta e cancela.
// Nunca imprime segredo nem token.
// Empresa sem nenhuma credencial no ambiente escolhido é pulada (aviso), não conta como falha.
//   EMPRESAS="Explorer,Mille Miglia,Overseas"  C6_AMBIENTE=sandbox|producao
const { cliente, criar, credenciais, pem } = require("./bancos/c6.js");

const ymd = d => d.toISOString().slice(0, 10);

// Mostra só o formato dos segredos CERT e KEY (tipo de cada bloco PEM e tamanho), nunca o conteúdo.
function diagnosticoPem(cred) {
  if (cred.faltam) return;
  const crypto = require("node:crypto");
  for (const k of ["CERT", "KEY"]) {
    const txt = String(cred[k] || "");
    const tipos = (txt.match(/-----BEGIN [^-]+-----/g) || []).map(x => x.replace(/-/g, "").trim());
    let ok = "";
    try { k === "CERT" ? new crypto.X509Certificate(pem(txt)) : crypto.createPrivateKey(pem(txt)); ok = "lido ok"; }
    catch (e) { ok = `não lido (${e.message.split("\n")[0]})`; }
    const extra = /Proc-Type|ENCRYPTED/.test(txt) ? " · parece protegido por senha" : "";
    console.log(`    ${cred.origem}_${k}: ${txt.length} caracteres · blocos: ${tipos.join(", ") || "nenhum"} · ${ok}${extra}`);
  }
}

async function testar(empresa) {
  console.log(`\n== ${empresa} ==`);
  let c;
  const cred = credenciais(empresa);
  if (cred.faltam && cred.faltam.length === 4) {
    console.log(`  – Sem credenciais neste ambiente (${cred.faltam[0].replace(/_CLIENT_ID$/, "")}_*): pulei.`);
    return null;
  }
  try { c = cliente(empresa); }
  catch (e) { console.log(`  ✗ ${e.message}`); diagnosticoPem(cred); return false; }
  console.log(`  Ambiente: ${c.ambiente} (${c.host}) · credenciais: ${c.origem}_*`);
  try {
    const t = await c.token();
    console.log("  ✓ Login ok");
    const escopos = t.scope.split(/\s+/).filter(Boolean);
    const cobranca = escopos.filter(s => /bankslip|pix|cob/i.test(s));
    console.log(`  Permissões de cobrança: ${cobranca.join(", ") || "nenhuma (pedir ao C6 boleto/Pix)"}`);
    console.log(`  Todas as permissões: ${escopos.join(", ")}`);
    console.log(`  Chave Pix para o boleto: ${c.pixChave ? "cadastrada" : "não cadastrada (boleto sai sem Pix)"}`);
  } catch (e) {
    console.log(`  ✗ ${e.message}`);
    if (/PEM|key|certificate|asn1|decoder/i.test(e.message)) diagnosticoPem(cred);
    if (e.detalhe) console.log("    Resposta do C6:", typeof e.detalhe === "string" ? e.detalhe : JSON.stringify(e.detalhe));
    return false;
  }
  const fim = new Date(), ini = new Date(Date.now() - 7 * 864e5);
  const r = await c.chamar("GET", `/v1/statement/?start_date=${ymd(ini)}&end_date=${ymd(fim)}`);
  if (r.status === 200) console.log(`  ✓ Extrato ok (${(r.json?.entries || []).length} lançamento(s) nos últimos 7 dias)`);
  else console.log(`  ! Extrato respondeu HTTP ${r.status} (o login funcionou; isso só importa para a conferência automática)`);
  if (process.env.BOLETO_TESTE === "1") {
    if (c.ambiente !== "sandbox") { console.log("  – Boleto de teste só no sandbox; pulei."); return true; }
    try {
      const banco = criar(empresa, { api: c, multa: 2, juros: 1 });
      const venc = ymd(new Date(Date.now() + 5 * 864e5));
      const cob = { id: `teste-${Date.now()}`, valor: 10, vencimento: venc, descricao: `Teste PJ Gestao de Imoveis ${empresa}`,
        pagador: { nome: "Pagador Teste", documento: "12345678909", endereco: "Av. Paulista, 1000", bairro: "Bela Vista",
          cep: "01310100", cidade: "Sao Paulo", uf: "SP" } };
      const e = await banco.emitir(cob);
      console.log(`  ✓ Boleto de teste emitido: ${e.id} · vence ${venc}`);
      console.log(`    Linha digitável: ${e.linhaDigitavel || "(vazia)"}`);
      console.log(`    Pix copia e cola: ${e.pixCopiaECola ? "ok" : "não veio"}`);
      const st = await banco.consultar({ ...cob, bancoId: e.id });
      console.log(`  ✓ Consulta: ${st.status}`);
      const cx = await banco.cancelar({ ...cob, bancoId: e.id });
      if (cx.cancelado) console.log(`  ✓ Cancelamento: ${(await banco.consultar({ ...cob, bancoId: e.id })).status}`);
      else console.log(`  – Cancelamento recusado por enquanto (${cx.motivo}). É normal logo depois de emitir; o robô tenta de novo na rodada seguinte.`);
    } catch (e) { console.log(`  ✗ Boleto de teste: ${e.message}`); return false; }
  }
  return true;
}

async function main() {
  const empresas = String(process.env.EMPRESAS || "Explorer,Mille Miglia").split(",").map(s => s.trim()).filter(Boolean);
  let ok = true, testadas = 0;
  for (const e of empresas) {
    const r = await testar(e);
    if (r !== null) { testadas++; ok = r && ok; }
  }
  if (!testadas) { console.log("\nNenhuma empresa tem credenciais neste ambiente."); process.exit(1); }
  console.log(ok ? "\nTudo certo (empresas com credenciais)." : "\nAlguma empresa falhou (veja acima).");
  if (!ok) process.exit(1);
}
main().catch(e => { console.error(e.message || e); process.exit(1); });
