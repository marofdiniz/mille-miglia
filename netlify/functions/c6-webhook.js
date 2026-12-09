// Recebe as notificações (webhooks) do C6: boleto, checkout, Pix e Pix Automático.
// Por enquanto só registra o evento no log da função (Netlify) e responde 200, para a homologação.
// O log da função fica só no painel do Netlify (não é público).
exports.handler = async event => {
  const corpo = event.isBase64Encoded ? Buffer.from(event.body || "", "base64").toString("utf8") : (event.body || "");
  console.log(JSON.stringify({
    c6_webhook: true, recebido_em: new Date().toISOString(), metodo: event.httpMethod, caminho: event.path,
    content_type: event.headers?.["content-type"], user_agent: event.headers?.["user-agent"],
    corpo: corpo.slice(0, 4000),
  }));
  return { statusCode: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ recebido: true }) };
};
