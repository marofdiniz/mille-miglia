// Sonda (sandbox): chama caminhos candidatos da API do C6 e mostra status + começo da resposta.
// Só para descobrir os endpoints na homologação. Nunca imprime segredo nem token.
const { cliente } = require("../bancos/c6.js");
const ymd = d => d.toISOString().slice(0, 10);
const hoje = ymd(new Date()), ini = ymd(new Date(Date.now() - 20 * 864e5));
const iso = d => d.toISOString().replace(/\.\d+Z$/, "Z");
const CAND = [
  ["GET", "/v1/balance/"], ["GET", "/v1/balance"], ["GET", "/v1/statement/balance"], ["GET", "/v1/statement/balance/"],
  ["GET", `/v1/statement/?start_date=${ini}&end_date=${hoje}`],
  ["POST", "/v1/bank_slips/", {}], ["POST", "/v1/checkouts/", {}], ["POST", "/v1/checkouts", {}],
  ["GET", "/v1/webhooks/"], ["POST", "/v1/webhooks/", {}],
  ["POST", "/v1/schedule_payments/decode", {}], ["GET", "/v1/schedule_payments/query"],
  ["GET", `/v1/c6pay/statement/receivables?page=0&size=10&start_date=${ini}&end_date=${hoje}`],
  ["GET", `/v1/c6pay/statement/transactions?page=0&size=10&start_date=${ini}&end_date=${hoje}`],
  ["GET", `/v2/pix/cob?inicio=${iso(new Date(Date.now()-5*864e5))}&fim=${iso(new Date())}`],
  ["GET", `/v1/pix/cob?inicio=${iso(new Date(Date.now()-5*864e5))}&fim=${iso(new Date())}`],
  ["GET", `/pix/cob?inicio=${iso(new Date(Date.now()-5*864e5))}&fim=${iso(new Date())}`],
  ["GET", `/v2/pix/loc?inicio=${iso(new Date(Date.now()-5*864e5))}&fim=${iso(new Date())}`],
  ["GET", `/v2/pix/pix?inicio=${iso(new Date(Date.now()-5*864e5))}&fim=${iso(new Date())}`],
  ["GET", `/v2/pix/rec?inicio=${iso(new Date(Date.now()-5*864e5))}&fim=${iso(new Date())}`],
  ["GET", `/v2/pix/webhookrec`], ["GET", `/v2/pix/webhook`],
];
(async () => {
  for (const e of String(process.env.EMPRESAS || "Explorer").split(",").map(s => s.trim())) {
    console.log(`\n== ${e} ==`);
    let c; try { c = cliente(e); } catch (x) { console.log("  ✗", x.message); continue; }
    if (c.ambiente !== "sandbox") { console.log("  só sandbox"); continue; }
    try { const t = await c.token(); console.log("  escopos:", t.scope); } catch (x) { console.log("  ✗", x.message, JSON.stringify(x.detalhe)); continue; }
    for (const [m, p, b, h] of (process.env.SONDA ? JSON.parse(process.env.SONDA) : CAND)) {
      const r = await c.chamar(m, p, b === null ? undefined : b, { headers: h || {} }).catch(x => ({ status: "ERRO", text: x.message }));
      console.log(`  ${m} ${p} -> ${r.status} ${String(r.text || "").replace(/\s+/g, " ").slice(0, 700)}`);
    }
  }
})();
