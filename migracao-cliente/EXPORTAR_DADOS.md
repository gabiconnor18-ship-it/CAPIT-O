# Exportar os dados atuais e importar no destino

Objetivo: levar produtos/estoque (e, se quiser, pedidos e
configurações) do banco do Gleison para o banco do cliente,
conferindo os totais antes e depois. Nada se apaga na origem.

## O que vale a pena levar

| Dado | Levar? | Observação |
|---|---|---|
| Produtos e estoque (`products`) | **Sim** | É o catálogo da loja, com preço, foto e estoque. |
| Configurações (`store_settings`) | Sim | WhatsApp, impressora, faixa de frete, entregas. Ou reconfigurar no admin em minutos. |
| Cupons (`coupons`) | Se for usar | O SQL de instalação já cria os cupons seed; conferir se quer manter. |
| Pedidos (`orders`) | Opcional | Histórico/faturamento. Loja nova pode começar zerada; se levar, levar também com cuidado (tem CPF e dados de clientes). |
| Clientes (`customers`) e logins | **Não** | Senha não migra. Cliente se cadastra de novo; cashback/pontos antigos não vão junto (combinar com o cliente como tratar). |
| Equipe (`admins`) | Não | Recriar em `/admin > Equipe e perfis` no destino. |
| Chat (`chat_messages`) | Não | Conversas antigas ficam na origem. |

## 1. Conferir os totais na origem (antes)

No SQL Editor do Supabase **do Gleison** (somente leitura):

```sql
select count(*) as produtos,
       sum(stock) as unidades_em_estoque,
       sum(price * stock) as valor_em_estoque
from public.products;

select count(*) as pedidos from public.orders;
select key from public.store_settings;
```

Anotar os números. São eles que têm que bater no destino.

## 2. Exportar

Opção simples (painel): **Table Editor > products > Export** (CSV ou
JSON), repetir para `store_settings` e, se for levar, `orders` e
`coupons`. Guardar os arquivos numa pasta com data, fora do Git
(pedido tem dado pessoal — não commitar, não mandar em grupo).

Opção completa (backup do banco): usar o `pg_dump` com a connection
string de **Project Settings > Database** do projeto de origem:

```bash
pg_dump "CONNECTION-STRING-DA-ORIGEM" \
  --data-only \
  --table=public.products \
  --table=public.store_settings \
  --table=public.coupons \
  -f exportacao-capitao.sql
```

(A connection string tem senha: colar só no terminal, nunca no chat.)

## 3. Importar no destino

Pré-requisito: `SUPABASE_SETUP.sql` já rodado no banco do cliente
(`SUPABASE_CLIENTE.md` passo 2), para as tabelas existirem.

- **Via SQL:** abrir o arquivo exportado, conferir que ele só tem
  `INSERT`/`COPY` das tabelas combinadas e rodar no SQL Editor do
  cliente. Se der conflito de chave duplicada (ex. cupom seed já
  existe), parar e resolver caso a caso — não forçar apagando tabela.
- **Via CSV:** Table Editor do destino > tabela > **Import data**,
  conferindo se as colunas casam. Para `products`, o `id` precisa
  ir junto, senão pedidos antigos e links quebram.

Ordem sugerida: `products` → `store_settings` → `coupons` →
`orders` (se for levar).

⚠️ Pedidos antigos referenciam clientes que não existem no destino.
Se importar `orders`, conferir se a importação aceita
`customer_id` nulo/inexistente; se travar, importar sem o vínculo de
cliente (histórico só para consulta/faturamento) ou deixar o
histórico na origem e começar zerado. Decidir com o cliente antes.

## 4. Conferir os totais no destino (depois)

Rodar as mesmas consultas do passo 1 no SQL Editor **do cliente** e
comparar:

- [ ] Quantidade de produtos igual.
- [ ] Unidades em estoque iguais (descontado o que vendeu na janela).
- [ ] Valor em estoque igual.
- [ ] Configurações presentes (WhatsApp/impressora/entregas).
- [ ] Abrir a loja de teste e ver produto com foto, preço e estoque.
- [ ] Abrir o admin e ver catálogo, estoque e configurações.

Divergiu? Não apontar o domínio ainda: corrigir a importação primeiro.

## 5. Janela da troca e estoque

- Fazer a exportação final em horário sem venda (madrugada ou loja
  fechada) ou pausar os pedidos durante a virada.
- Depois de importar, qualquer venda na loja antiga **não** aparece
  na nova. Por isso a virada do domínio (`DNS_DOMINIO.md`) vem logo
  depois da importação conferida.
- Guardar a exportação como backup mesmo depois de migrar.

## Alternativa: recomeçar o catálogo

Se o cliente preferir começar limpo: rodar o `IMPORT_238.sql` da raiz
do projeto no banco dele (238 produtos da planilha, com foto
ilustrativa) e ajustar preço/estoque no admin. Lembrar que esse
estoque é o de 2026-12-29 e que os demais produtos da planilha
(5.635 sem estoque) continuam fora até serem cadastrados.
