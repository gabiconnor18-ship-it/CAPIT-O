# Kit de migração — Capitão Embalagens para o cliente

Este kit deixa tudo esquematizado para tirar a loja do banco e da DNS do
Gleison e colocar na estrutura do cliente. Quando o Gleison falar
**"estou jogando na VPS do meu cliente"** (ou "no Supabase do cliente"),
é só seguir estes arquivos na ordem, com a ajuda do jarves.

> **Regra de ouro:** nenhuma senha, chave ou token vai no chat.
> Cada segredo é colado direto onde ele mora (painel do Supabase, Vercel
> ou arquivo `.env` na VPS). Nos documentos só está escrito **onde pegar**
> e **onde colar**.

## Os dois caminhos possíveis

| Caminho | Como fica | Quando usar |
|---|---|---|
| **A) Supabase do cliente + Vercel** (recomendado) | Banco e login no Supabase criado na conta do cliente; loja continua na Vercel (conta do cliente ou do Gleison). Só trocam as variáveis. | Mais simples, barato e seguro. É o caminho testado hoje. |
| **B) VPS do cliente** | A loja roda num servidor do cliente (Docker). O banco continua sendo Supabase — na nuvem do cliente (recomendado) ou auto-hospedado na própria VPS (mais pesado e trabalhoso). | Quando o cliente faz questão de servidor próprio. |

⚠️ **Importante e honesto:** a loja usa Supabase de verdade (login/Auth,
regras de segurança RLS e funções do banco). Um Postgres "puro" sozinho
**não** substitui o Supabase sem reescrever parte do sistema. Por isso,
mesmo na VPS, o banco recomendado é o Supabase do cliente. O caminho
auto-hospedado está explicado em `VPS_CLIENTE.md`, com os custos dele.

## O que migra

1. **Código** — repositório GitHub `gabiconnor18-ship-it/CAPIT-O`,
   branch `fix/backend-supabase-auth` (é ela que está em produção;
   a `main` está antiga — não usar).
2. **Banco** — tabelas `products`, `customers`, `admins`, `orders`,
   `coupons`, `chat_messages`, `store_settings`, regras RLS, funções e
   triggers. Tudo isso nasce de um arquivo só: `SUPABASE_SETUP.sql`
   (seções 0 a 10, idempotente — pode rodar de novo sem duplicar).
3. **Produtos e estoque** — os produtos atuais (239 no ar em
   2026-12-29) exportados do banco atual, ou reimportados pelo
   `IMPORT_238.sql` + ajustes. Ver `EXPORTAR_DADOS.md`.
4. **Usuários e admin** — contas de login **não** migram com senha.
   Cria-se o admin novo no Supabase do cliente e a equipe é recriada
   em `/admin > Equipe e perfis`. Clientes se cadastram de novo.
5. **Pedidos** — histórico pode ser exportado e importado (opcional;
   loja nova pode começar zerada). Ver `EXPORTAR_DADOS.md`.
6. **Configurações da loja** — WhatsApp, impressora, faixa de frete e
   opções de entrega ficam em `store_settings`; exportar/importar ou
   reconfigurar no admin (leva minutos).
7. **Domínio/DNS** — apontar o domínio do cliente para a Vercel ou
   para a VPS. Ver `DNS_DOMINIO.md`.
8. **Variáveis de ambiente** — as chaves novas do Supabase do cliente
   (e Mercado Pago/Gemini, se for usar) entram na Vercel ou no `.env`
   da VPS. Lista completa em `SUPABASE_CLIENTE.md` e no `.env.example`
   desta pasta.
9. **PIX Mercado Pago** — aplicação e webhook na conta do cliente
   (ainda não ativado nem na loja atual; ativar já no destino).

## Ordem das etapas (resumo)

1. Cliente cria as contas dele (Supabase e, se for o caso, Vercel/VPS
   e domínio) — checklist do que pedir em `CHECKLIST_MIGRACAO.md`.
2. Criar o projeto Supabase do cliente e rodar o `SUPABASE_SETUP.sql`.
3. Importar produtos/estoque (e pedidos/configurações, se quiser).
4. Criar o administrador e a equipe.
5. Subir a loja apontando para o banco novo (Vercel ou VPS) **num
   endereço de teste**, sem mexer no domínio ainda.
6. Testar tudo no endereço de teste: pedido completo, PDV, comanda,
   impressora, WhatsApp, perfis, PIX.
7. Apontar o domínio do cliente (DNS) e conferir o HTTPS.
8. Só depois de validar: desligar/arquivar a estrutura antiga do
   Gleison (banco e DNS dele), mantendo backup.

## Tempo estimado

- Caminho A (Supabase do cliente + Vercel): **1 a 2 horas** de trabalho,
  fora o tempo de propagação do DNS (minutos a algumas horas).
- Caminho B (VPS): **meio dia**, contando instalar Docker, subir a loja,
  HTTPS e backup. Supabase auto-hospedado na VPS: somar mais meio dia
  e manutenção contínua.

## Riscos e como evitar

- **Perder dados:** exportar tudo antes e conferir contagens
  antes/depois (`EXPORTAR_DADOS.md`). Não apagar nada do Gleison
  até o destino estar validado.
- **Loja fora do ar:** migrar primeiro para endereço de teste; o
  domínio só muda no final, com a loja nova já funcionando.
- **Chave vazada:** `service_role` nunca vai no navegador nem no chat;
  só no servidor. Se vazar, gerar outra no painel do Supabase.
- **Estoque divergente:** congelar vendas durante a janela de troca
  (ou migrar de madrugada) e conferir o estoque no destino.
- **Admin sem acesso:** criar e testar o admin novo **antes** de
  apontar o domínio.

## Rollback (voltar atrás)

Enquanto a estrutura antiga do Gleison não for apagada, voltar é
simples: reapontar o DNS para o endereço antigo (ou trocar as
variáveis de volta na Vercel) e a loja antiga volta a responder.
Por isso a etapa 8 (desligar o antigo) só acontece dias depois,
com tudo conferido. Detalhes em `DNS_DOMINIO.md`.

## Arquivos deste kit

- `README.md` — este arquivo (visão geral).
- `SUPABASE_CLIENTE.md` — banco e login na conta do cliente.
- `VPS_CLIENTE.md` — loja rodando no servidor do cliente (+
  `docker-compose.yml` e `.env.example` de exemplo nesta pasta).
- `DNS_DOMINIO.md` — domínio do cliente, propagação, SSL e rollback.
- `EXPORTAR_DADOS.md` — tirar os dados atuais e colocar no destino.
- `CHECKLIST_MIGRACAO.md` — lista marcável do dia da migração.
