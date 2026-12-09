// Recebe as notificações (webhooks) do C6: boleto, checkout, Pix e Pix Automático.
// Por enquanto só guarda o evento (Netlify Blobs, loja "c6-webhooks") e responde 200, para a homologação.
// GET ?eventos=1 lista os últimos eventos, mas SÓ fora da produção (deploy preview do sandbox),
// para nunca expor dados de inquilinos.
import { getStore } from "@netlify/blobs";

export default async (req, context) => {
  const loja = getStore("c6-webhooks");
  if (req.method === "GET") {
    if (context.deploy?.context === "production") return new Response("Não disponível.", { status: 404 });
    const { blobs } = await loja.list();
    const chaves = blobs.map(b => b.key).sort().slice(-50);
    const eventos = await Promise.all(chaves.map(k => loja.get(k, { type: "json" })));
    return Response.json(eventos);
  }
  const corpo = await req.text();
  const ev = { recebido_em: new Date().toISOString(), metodo: req.method, content_type: req.headers.get("content-type"),
    user_agent: req.headers.get("user-agent"), corpo: corpo.slice(0, 8000) };
  console.log("c6_webhook", JSON.stringify(ev).slice(0, 2000));
  await loja.setJSON(`${ev.recebido_em}-${Math.random().toString(36).slice(2, 8)}`, ev);
  return Response.json({ recebido: true });
};

export const config = { path: "/.netlify/functions/c6-webhook" };
