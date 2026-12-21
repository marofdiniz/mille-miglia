# PJ Gestão de Imóveis

App em um arquivo só (`index.html`) com dados no Firebase (projeto `mille-miglia-32367`).

## Login

O app agora pede e-mail e senha (Firebase Authentication). Cada pessoa tem o seu acesso.
As regras em `firestore.rules` e `storage.rules` fazem o banco só aceitar quem fez login.

Ordem para ligar sem ninguém ficar trancado para fora:

1. Firebase › Authentication › Sign-in method: ligar **E-mail/senha**.
2. Authentication › Users › Add user: criar um usuário para cada pessoa (Marô, financeiro, …).
3. Publicar este `index.html` no lugar do antigo e testar o login.
4. Só então colar as regras: Firestore › Rules (conteúdo de `firestore.rules`) e Storage › Rules (conteúdo de `storage.rules`) › Publicar.

## Conferir extrato (botão 🏦 em Receitas e Despesas)

Suba o extrato do C6 em OFX ou CSV. O app:

- reconhece os **aluguéis que entraram** pelo nome do inquilino e pelo valor do aluguel e cria a receita do mês;
- reconhece as **contas pagas** pelo valor e pela data perto do vencimento e marca a despesa como paga
  (despesas pagas pelo inquilino ficam de fora);
- mostra tudo numa lista para conferir. O que não reconheceu fica como "Ignorar" e dá para escolher à mão;
- guarda o código de cada movimentação (`extrato_id`), então subir o mesmo extrato de novo não lança duas vezes.

Se o valor pago for diferente do previsto, a despesa passa a ter o valor pago e guarda o previsto em `valor_previsto`.

## Financeiro de imobiliária

Tudo fica no mesmo Firebase. Os dados antigos continuam valendo: nada foi apagado nem convertido.

- **Plano de contas por natureza** (Relatórios › DRE › Plano de contas). Receitas: aluguel próprio, taxa de administração,
  taxa da 1ª locação, comissão de venda, vistoria/laudos, outras. Despesas: impostos, comissão de corretores, marketing/portais,
  fixas, custos dos imóveis, financeiro, outras. Lançamentos antigos sem categoria são classificados pelo tipo
  (Condomínio → custos dos imóveis, Carnê Leão → impostos...). Dá para escolher a conta ao lançar ou editar.
- **Cadastros** (aba Contratos): pessoas (proprietário, inquilino, comprador, corretor) e contratos.
  O botão "📥 Trazer aluguéis dos imóveis" cria um contrato para cada imóvel alugado que ainda não tem.
- **Contas a receber** (Contas › A receber): cada contrato de locação gera a parcela do mês (aluguel + encargos cobrados junto)
  e cada venda gera a comissão, que pode ser parcelada. "Receber" dá baixa; "Vincular" usa uma receita que já tinha sido
  lançada (extrato ou robô de cobrança) para não contar duas vezes. O "Conferir extrato" também reconhece parcelas.
- **Conta de terceiros** (Contas › Terceiros): em imóvel de terceiro o aluguel entra como dinheiro do proprietário, a taxa
  vira receita da empresa e o resto vira um repasse a pagar. Esse dinheiro fica fora do Início, das Receitas/Despesas, do DRE
  e do fluxo de caixa.
- **Venda**: ao receber cada parcela da comissão, a parte do corretor vira uma comissão a pagar.
- **Relatórios**: fluxo de caixa (realizado e previsto), DRE mensal ou anual, extrato do proprietário, inadimplência por
  faixa de atraso e comissões a pagar por corretor. Todos imprimem/salvam em PDF.

Coleções novas no Firestore: `pessoas`, `contratos`, `parcelas` (id `<contrato>_AAAA-MM` para aluguel e `<contrato>_pN` para venda).
As regras atuais já cobrem (qualquer coleção, só com login).

## Robô do mês (`gerar-mes.js`)

Todo dia às 6h (Brasília) o GitHub Actions garante que o mês atual e o próximo já tenham as despesas recorrentes
lançadas, igual ao botão "🔄 Gerar meses": usa a despesa recorrente mais recente de cada imóvel + tipo como modelo,
cria como pendente com "confirmar valor" e nunca duplica. Também cria as parcelas a receber dos contratos de locação
desses meses (mesma regra do botão "🔄 Gerar parcelas", lida do próprio `index.html`).

Segredo necessário (Settings › Secrets and variables › Actions): `FIREBASE_SERVICE_ACCOUNT`, o JSON da conta de
serviço do Firebase do projeto **mille-miglia-32367** (Configurações do projeto › Contas de serviço › Gerar nova chave
privada). Todos os robôs param com erro se a chave for de outro projeto.

Para testar sem criar nada: Actions › Robô do mês › Run workflow, com "Só simular" marcado.

## Relatórios por e-mail (`relatorios.js`)

GitHub Actions › "Relatórios por e-mail". Usa a conta de serviço do Firebase (como o Robô do mês),
então funciona com o banco fechado por login. Substitui as funções do site Netlify `millemigliarelatorios`.

- **Dia 15, 8h**: relatório mensal do mês anterior: receitas, (−) impostos, (−) custos e despesas e
  resultado líquido, o mesmo por imóvel, contas a pagar em aberto e aluguéis em atraso.
- **Todo dia, 8h**: lembrete de contas que vencem nos próximos 3 dias ou já venceram (só envia se houver).

Segredos (Settings › Secrets and variables › Actions): `RESEND_API_KEY`, `RELATORIO_PARA`
(e-mails separados por vírgula) e, opcional, `RELATORIO_DE` (remetente de um domínio verificado no Resend).
Sem domínio verificado, o Resend só entrega para o e-mail do dono da conta: o robô manda só para ele e avisa no log.
O log das Actions é público (repositório público), por isso não mostra valores.
Para reenviar um mês: Run workflow, tipo "mensal", mês e ano.

## Testes

`npm test`

## Cobrança automática no C6 (boleto com Pix)

Homologação do C6 aprovada (BolePIX). Produção usa credenciais **separadas** das do sandbox.

1. O responsável pela conta (manager) de cada empresa entra no Web Banking do C6 › menu (três pontinhos) ›
   **Integrações via API** › escolhe o parceiro, dá uma descrição, marca o produto **BolePIX** e gera as credenciais
   e o certificado.
2. Em GitHub › Settings › Secrets and variables › Actions, criar (ex. para a Explorer; para a Mille Miglia troque
   `EXPLORER` por `MILLE_MIGLIA`, para a Overseas por `OVERSEAS`):
   `C6_PROD_EXPLORER_CLIENT_ID`, `C6_PROD_EXPLORER_CLIENT_SECRET`, `C6_PROD_EXPLORER_CERT` (conteúdo do .crt/.pem),
   `C6_PROD_EXPLORER_KEY` (conteúdo do .key) e `C6_PROD_EXPLORER_PIX_CHAVE` (chave Pix aleatória da empresa no C6).
3. Actions › **Testar conexão com o C6** › Run workflow com ambiente `producao` (só faz login e lê o extrato, não gera boleto).
4. Actions › **Cobrança automática** › Run workflow com "Só simular" marcado, para ver o que seria gerado.
5. Para valer: rodar sem "Só simular" e, depois, ligar o horário automático em `.github/workflows/cobranca.yml`.

Os segredos `C6_<EMPRESA>_*` (sem PROD) continuam sendo os do sandbox.

## Extrato automático do C6 (`extrato.js`)

Lê o extrato de cada empresa pela API do C6 e faz sozinho o que o botão 🏦 Conferir extrato faz:

- entrada que bate com parcela de contrato → baixa da parcela; com o aluguel de um imóvel → receita do aluguel;
- saída que bate com despesa pendente (valor exato, vencimento perto) → despesa marcada como paga;
- já lançado à mão ou pelo robô de cobrança (mesmo valor, data até 5 dias) → só liga, não duplica;
- o resto → despesa paga / receita em "Geral", com a etiqueta **🏦 C6 · conferir**. Editar e salvar tira a etiqueta.
- Imóvel com boleto do robô de cobrança em aberto: espera 3 dias para a baixa vir pelo boleto.
- Gastos pessoais (palavras em `IGNORAR` no `extrato.yml`, hoje débito no cartão e salão) não entram.
- Lançamento do robô apagado no app não volta (coleção `extrato_c6` guarda o que já foi tratado).

Cada movimentação é lançada uma vez só (`extrato_id = "c6:<id do C6>"`). Precisa da permissão **Extrato**
(`statement.read`) na chave de produção de cada empresa (Web Banking › Integrações via API).

Actions › **Extrato C6 automático** › Run workflow com "Só simular" marcado mostra o que seria lançado.
Depois de conferir, ligar o horário em `.github/workflows/extrato.yml`.
