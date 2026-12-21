// Apaga o que o robô do extrato C6 gravou num projeto Firebase errado (21/12/2026: foi no da Daytona).
// Só apaga: receitas/despesas com origem "extrato_c6" e os documentos da coleção "extrato_c6".
// Recusa rodar se a conta de serviço não for do projeto PROJETO_ESPERADO.
//   FIREBASE_SERVICE_ACCOUNT, PROJETO_ESPERADO (ex.: daytona-d4af5), DRY_RUN=1 só lista
const { lerContaServico } = require("../gerar-mes.js");
async function main() {
  const conta = lerContaServico(process.env.FIREBASE_SERVICE_ACCOUNT);
  const esperado = String(process.env.PROJETO_ESPERADO || "").trim();
  if (!esperado || conta.project_id !== esperado) throw new Error(`Conta de serviço é do projeto ${conta.project_id}, esperado ${esperado || "(vazio)"}: não apago nada.`);
  const dry = process.env.DRY_RUN === "1";
  const admin = require("firebase-admin");
  admin.initializeApp({ credential: admin.credential.cert(conta) });
  const db = admin.firestore();
  // Só o que o nosso robô anotou na coleção extrato_c6 (ids "c6:..."), para não tocar em nada da própria Daytona.
  const e = await db.collection("extrato_c6").get();
  const nossos = new Set(e.docs.map(d => d.id));
  let n = 0;
  for (const col of ["receitas", "despesas"]) {
    const s = await db.collection(col).where("origem", "==", "extrato_c6").get();
    for (const d of s.docs) {
      const x = d.data();
      if (!nossos.has(x.extrato_id)) { console.log(`pulei ${col}/${d.id}: extrato_id ${x.extrato_id} não é do robô`); continue; }
      console.log(`${dry ? "(simulação) " : ""}apagar ${col}/${d.id}: ${x.empresa || ""} ${x.recebido_em || x.pago_em || ""} R$ ${x.valor} ${x.descricao_banco || x.tipo || ""}`);
      if (!dry) await d.ref.delete();
      n++;
    }
  }
  for (const d of e.docs) { if (!dry) await d.ref.delete(); }
  console.log(`${dry ? "Simulação: " : ""}${n} lançamento(s) e ${e.size} anotação(ões) do robô ${dry ? "seriam apagados" : "apagados"} no projeto ${conta.project_id}.`);
}
main().catch(e => { console.error(e.message || e); process.exit(1); });
