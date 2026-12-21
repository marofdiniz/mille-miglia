// Agenda um pagamento de boleto no C6 (Agendamento de Pagamentos, /v1/schedule_payments)
// e envia o grupo para APROVAÇÃO no banco. Nada é pago aqui: quem autoriza é a pessoa
// no Web Banking/app do C6.
//
// Uso (workflow "Agendar pagamento C6"): EMPRESA, CODIGO_BARRAS (44 dígitos) ou
// LINHA_DIGITAVEL (47 dígitos), VALOR esperado e DESCRICAO. O script confere o valor
// embutido no código de barras com o VALOR informado e para se divergir.
const { cliente } = require("./bancos/c6.js");

const espera = ms => new Promise(r => setTimeout(r, ms));
const soDigitos = s => String(s || "").replace(/\D/g, "");

// Linha digitável (47) -> código de barras (44).
function linhaParaBarras(linha) {
  const d = soDigitos(linha);
  if (d.length !== 47) throw new Error(`Linha digitável precisa ter 47 dígitos (veio ${d.length}).`);
  return d.slice(0, 4) + d[32] + d.slice(33) + d.slice(4, 9) + d.slice(10, 20) + d.slice(21, 31);
}

// Valor embutido no código de barras (posições 10-19, em centavos).
const valorDoBarras = bc => Number(bc.slice(9, 19)) / 100;

async function main() {
  const empresa = process.env.EMPRESA || "Mille Miglia";
  const valor = Number(String(process.env.VALOR || "").replace(",", "."));
  const descricao = process.env.DESCRICAO || "Pagamento agendado via API";
  let barras = soDigitos(process.env.CODIGO_BARRAS);
  if (!barras && process.env.LINHA_DIGITAVEL) barras = linhaParaBarras(process.env.LINHA_DIGITAVEL);
  if (barras.length !== 44) throw new Error(`Código de barras precisa ter 44 dígitos (veio ${barras.length}).`);
  if (!valor) throw new Error("Informe VALOR (esperado) para conferir com o boleto.");
  const embutido = valorDoBarras(barras);
  if (Math.abs(embutido - valor) > 0.005)
    throw new Error(`Valor do boleto (R$ ${embutido.toFixed(2)}) difere do informado (R$ ${valor.toFixed(2)}). Parei sem agendar.`);

  const c = cliente(empresa);
  console.log(`Empresa: ${empresa} · ambiente: ${c.ambiente} · ${descricao} · R$ ${valor.toFixed(2)}`);
  if (c.ambiente !== "producao") throw new Error("Agendamento real só em produção (C6_AMBIENTE=producao).");

  const decode = await c.chamar("POST", "/v1/schedule_payments/decode", {
    items: [{ amount: valor, content: barras }],
  });
  console.log(`Decode: HTTP ${decode.status} ${JSON.stringify(decode.json ?? decode.text).slice(0, 600)}`);
  if (decode.status >= 300) throw new Error("C6 recusou o decode do boleto.");
  const grupo = decode.json?.group_id || decode.json?.id;
  if (!grupo) throw new Error("Decode não retornou group_id.");

  await espera(5000);
  const itens = await c.chamar("GET", `/v1/schedule_payments/${grupo}/items`);
  console.log(`Itens do grupo ${grupo}: HTTP ${itens.status} ${JSON.stringify(itens.json ?? itens.text).slice(0, 800)}`);

  const submit = await c.chamar("POST", "/v1/schedule_payments/submit", {
    group_id: grupo, uploader_name: "PJ Gestao de Imoveis",
  });
  console.log(`Submit para aprovação: HTTP ${submit.status} ${JSON.stringify(submit.json ?? submit.text).slice(0, 600)}`);
  if (submit.status >= 300) throw new Error("C6 recusou o envio do grupo para aprovação.");
  console.log(`OK: pagamento de R$ ${valor.toFixed(2)} (${descricao}) aguardando autorização no C6. Grupo: ${grupo}`);
}

main().catch(e => { console.error("ERRO:", e.message); process.exit(1); });
