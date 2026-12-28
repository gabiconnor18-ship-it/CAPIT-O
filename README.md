# Capitão Embalagens

Loja virtual (React + Vite no front, servidor Node/Express) com banco de dados
e login no [Supabase](https://supabase.com): catálogo, pedidos e perfis ficam
no Postgres do Supabase, e a autenticação é o **Supabase Auth** (nenhuma senha
é guardada nas tabelas da loja).

> 💳 **PIX via Mercado Pago (opcional).** Com
> `MERCADO_PAGO_ACCESS_TOKEN` + `MERCADO_PAGO_WEBHOOK_SECRET` configurados, o
> checkout gera QR Code dinâmico e a confirmação chega pelo webhook assinado
> (`/api/webhooks/mercado-pago`). Sem essas variáveis, o PIX fica **desativado**
> no checkout (só pagar na entrega/retirada) — nenhum QR fictício é gerado.
> Ver passo 7.

## 1. Criar o projeto no Supabase

1. Crie uma conta em [supabase.com](https://supabase.com) e um projeto novo
   (guarde a senha do banco que ele pede na criação).
2. Se você já tinha rodado uma versão antiga do `SUPABASE_SETUP.sql` em outro
   projeto (tabelas `customers`/`admins` com coluna de senha), use um projeto
   **novo** — o script atual detecta o formato antigo e para sem alterar nada.

## 2. Criar as tabelas (rodar o SQL)

1. No painel do projeto, abra **SQL Editor**.
2. Cole o conteúdo inteiro de [`SUPABASE_SETUP.sql`](./SUPABASE_SETUP.sql) e
   clique em **Run**.
3. O script cria `products`, `customers` (perfil ligado ao Supabase Auth),
   `admins`, `orders` e `coupons`, ativa RLS em tudo, cria as RPCs
   transacionais (`create_order_transaction`, `confirm_pix_payment`,
   `reverse_order_transaction` — só `service_role` executa) e semeia os
   cupons divulgados (CAPIBAX, CAPIREI, VOLTASAULAS, CAPI5). Pode ser
   executado de novo sem duplicar nada.

Resumo do acesso (RLS): visitante só lê produtos ativos; cliente logado só vê
o próprio perfil e os próprios pedidos; **cupons não são listáveis pelo
público** (só admin gerencia; o cliente valida um código pela API); quem está
em `admins` tem acesso total às tabelas operacionais. No cadastro, um trigger
cria o perfil em `customers` automaticamente.

Pedido é criado **só pela API**, que chama a RPC `create_order_transaction`:
numa única transação ela recalcula o total pelos preços do banco, valida e
conta o uso do cupom, baixa o estoque e debita/credita cashback e pontos. Se
algo falhar (estoque, cupom inválido...), nada é gravado. PIX rejeitado/
cancelado/expirado estorna estoque, cashback e uso do cupom via
`reverse_order_transaction` (idempotente).

## 3. Pegar as chaves

Em **Project Settings > API**, copie:

| Valor no painel | Variável |
| --- | --- |
| Project URL | `SUPABASE_URL` e `VITE_SUPABASE_URL` (mesma URL) |
| `anon` `public` | `VITE_SUPABASE_ANON_KEY` (pública, pode ir ao navegador) |
| `service_role` `secret` | `SUPABASE_SERVICE_ROLE_KEY` (secreta, **só no servidor**) |

A `service_role` ignora todas as regras de RLS: nunca coloque essa chave no
front-end nem em variável com prefixo `VITE_` (variáveis `VITE_*` vão para o
JavaScript que qualquer visitante baixa).

## 4. Criar o primeiro usuário e promover a admin

1. No painel, vá em **Authentication > Users > Add user** e crie o usuário
   (e-mail + senha). Esse será o login do administrador.
2. Copie o **UUID** desse usuário na lista de usuários.
3. No **SQL Editor**, promova-o a admin (troque pelo UUID real):

   ```sql
   insert into public.admins (user_id)
   values ('00000000-0000-0000-0000-000000000000')
   on conflict (user_id) do nothing;
   ```

Clientes comuns se cadastram pela própria loja (Supabase Auth) e ganham o
perfil em `customers` automaticamente; eles **não** entram em `admins`.

## 5. Rodar localmente

Pré-requisito: Node.js instalado.

```bash
npm install
cp .env.example .env   # preencha o .env com as chaves do passo 3
npm run dev
```

O servidor sobe em `http://localhost:3000` (porta definida por `PORT` no
`.env`). O `.env` preenchido nunca deve ser commitado. `GEMINI_API_KEY` é
opcional (chatbot de suporte); sem ela, o chat usa respostas locais.

## 6. Deploy na Vercel

1. Importe o repositório na [Vercel](https://vercel.com) (ou use o projeto já
   existente ligado a este repo).
2. Em **Project Settings > Environment Variables**, cadastre as variáveis do
   [`.env.example`](./.env.example) com os valores reais:
   `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`,
   `VITE_SUPABASE_ANON_KEY`, `GEMINI_API_KEY` (opcional),
   `MERCADO_PAGO_ACCESS_TOKEN`, `MERCADO_PAGO_WEBHOOK_SECRET`,
   `APP_BASE_URL` (URL pública da loja) e `NODE_ENV=production`.
3. Faça o deploy (push na branch de produção ou **Deploy** no painel).
   Alterou variável de ambiente? É preciso **redeploy** para valer — em
   especial as `VITE_*`, que são embutidas no build do front.

## Problemas comuns

- **"Formato antigo detectado" ao rodar o SQL:** o projeto tinha as tabelas
  antigas com senha. Use um projeto Supabase novo (passo 1).
- **Loja sem produtos / erro de permissão (RLS):** confira se o SQL rodou até
  o fim, se os produtos estão com `is_active = true` e se as chaves no
  ambiente são do mesmo projeto onde o SQL foi executado.
- **Login não funciona:** confira `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY`
  e se o usuário existe em **Authentication > Users**. Se a confirmação de
  e-mail estiver ativada no Supabase Auth, o cliente precisa confirmar o
  e-mail antes de entrar.
- **Admin sem acesso total:** confira se o UUID inserido em `admins` é o do
  usuário logado (passo 4).

## 7. Ativar o PIX (Mercado Pago)

1. Crie/acesse sua conta em [mercadopago.com.br](https://www.mercadopago.com.br)
   e, em **Mercado Pago Developers > Suas integrações**, crie uma aplicação.
2. Em **Credenciais de produção**, copie o **Access Token** para
   `MERCADO_PAGO_ACCESS_TOKEN` (só no servidor/Vercel, nunca `VITE_*`).
   Para testar antes, use as credenciais de teste e usuários de teste do MP.
3. Em **Webhooks**, cadastre a URL
   `https://<sua-loja>/api/webhooks/mercado-pago`, selecione o evento de
   **pagamentos** e copie o **segredo de assinatura** para
   `MERCADO_PAGO_WEBHOOK_SECRET`.
4. Defina `APP_BASE_URL=https://<sua-loja>` (sem barra no final) e faça
   redeploy. O checkout passa a oferecer PIX; sem essas variáveis, ele avisa
   que o PIX está indisponível e oferece pagar na entrega/retirada.

Fluxo: finalizar pedido PIX → backend cria a cobrança dinâmica no MP
(`external_reference` = id do pedido, expira em 30 min) → cliente paga o QR
Code/copia e cola → webhook assinado reconsulta o pagamento na API do MP e,
se aprovado, confirma o pedido (`confirm_pix_payment`); se rejeitado/
cancelado/estornado, estorna estoque/cashback/cupom
(`reverse_order_transaction`). Confirmação manual pelo admin continua
existindo só para casos excepcionais.

## Cupons

Admin logado gerencia em **Perfil > Painel Gerencial > Cupons** (criar,
ativar/desativar, excluir) — tudo via API protegida na tabela `coupons`.
Cliente digita o código no carrinho; a validação e o desconto definitivo são
do servidor. Limite de usos (`max_redemptions`) e validade
(`starts_at`/`expires_at`) podem ser ajustados direto na tabela pelo SQL
Editor, se precisar.
