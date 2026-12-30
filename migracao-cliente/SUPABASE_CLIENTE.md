# Supabase do cliente — banco e login

Objetivo: criar o banco da loja **na conta do cliente**, para a loja
sair do Supabase do Gleison. Vale para os dois caminhos (Vercel ou VPS):
quem muda é só onde a loja roda; o banco é este.

> Nenhuma chave vai no chat. Cada valor é copiado do painel do Supabase
> e colado direto na Vercel ou no `.env` da VPS.

## 1. Criar a conta e o projeto (cliente faz, Gleison acompanha)

1. Cliente cria a conta em https://supabase.com com o e-mail **dele**
   (pode entrar com GitHub ou e-mail/senha dele).
2. **New project**: nome ex. `capitao-embalagens`, região
   **South America (São Paulo)** se disponível, senha do banco forte
   guardada pelo cliente num gerenciador de senhas (não mandar no chat).
3. Aguardar o projeto ficar pronto (alguns minutos).
4. Se o Gleison for operar, o cliente convida o Gleison como membro
   da organização (Organization > Team > Invite), em vez de compartilhar
   a senha da conta.

Plano: o gratuito aguenta o começo (como hoje). Se a loja crescer ou
precisar de backup diário automático e projeto sempre ligado, avaliar
o plano pago na conta do cliente.

## 2. Criar as tabelas e regras (SQL)

1. No painel do projeto novo: **SQL Editor > New query**.
2. Abrir o arquivo `SUPABASE_SETUP.sql` da raiz do projeto (é o
   completo, seções 0 a 10: tabelas, RLS, funções, cupons, chat,
   configurações, perfis de equipe e correções). **Não** precisa rodar
   os arquivos separados (`CHAT_ADMIN.sql`, `STORE_SETTINGS.sql`,
   `PERFIS.sql`, `CORRECOES_MEDIAS.sql`) — eles já estão dentro dele.
3. Colar o conteúdo integral e clicar **Run**. Se aparecer aviso de
   operação destrutiva, confirmar (é a instalação autorizada; o arquivo
   é idempotente, rodar de novo não duplica).
4. Conferir o resultado sem erro. Se der erro, parar e anotar a
   mensagem exata antes de tentar de novo.

Dica prática: o arquivo é grande (~1.700 linhas). Colar de uma vez
costuma funcionar no Chrome do computador; se o navegador travar ou
cortar, dividir em partes pelas seções numeradas e rodar em ordem.

## 3. Importar produtos e estoque

Duas opções (detalhes e conferência em `EXPORTAR_DADOS.md`):

- **Levar o catálogo atual:** exportar `products` do banco do Gleison
  e importar no banco do cliente (preço, estoque e foto vêm juntos).
- **Começar do zero:** rodar o `IMPORT_238.sql` da raiz do projeto
  (os 238 produtos com estoque da planilha) e cadastrar o resto pelo
  admin. Atenção: o estoque desse arquivo é o de 2026-12-29; conferir
  e ajustar no admin depois.

Conferência rápida no SQL Editor do cliente:

```sql
select count(*) as produtos, sum(stock) as unidades_em_estoque
from public.products;
```

O número tem que bater com o combinado antes de seguir.

## 4. Criar o administrador

1. Painel do Supabase do cliente: **Authentication > Users > Add user**.
   E-mail do administrador (do cliente ou do Gleison, conforme
   combinado), senha forte, marcar **Auto Confirm User**.
2. No **SQL Editor**, promover esse usuário a administrador
   (trocar o e-mail pelo usado acima):

```sql
insert into public.admins (user_id, role, name, active)
select id, 'admin', 'Administrador', true
from auth.users
where email = 'EMAIL-DO-ADMIN@EXEMPLO.COM'
on conflict (user_id) do update
  set role = 'admin', active = true;
```

3. Conferir:

```sql
select role, name, active from public.admins;
```

Deve aparecer 1 linha, `admin`, ativa.

4. A equipe (atendente/gerente) **não** se cria aqui: depois que a loja
   estiver no ar no destino, criar em `/admin > Equipe e perfis`.
   Contas de clientes da loja antiga não migram; eles se cadastram
   de novo no site novo.

## 5. Pegar as chaves (onde pegar, onde colar)

No painel do projeto do cliente: **Project Settings > API**.

| Valor | Onde pegar | Onde colar |
|---|---|---|
| Project URL | Settings > API > Project URL | `SUPABASE_URL` e `VITE_SUPABASE_URL` |
| anon public | Settings > API > Project API keys > `anon` | `VITE_SUPABASE_ANON_KEY` (pública, protegida por RLS) |
| service_role | Settings > API > Project API keys > `service_role` | `SUPABASE_SERVICE_ROLE_KEY` — **só no servidor**, nunca com prefixo `VITE_`, nunca no chat |

## 6. Ligar a loja no banco novo

### Se a loja ficar na Vercel

1. Projeto Vercel (conta do cliente, ou o atual transferido):
   **Settings > Environment Variables**.
2. Cadastrar/atualizar, em Production (e Preview, se usar):
   `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`,
   `VITE_SUPABASE_ANON_KEY` com os valores do passo 5.
   Se for ativar PIX/Gemini, cadastrar também
   `MERCADO_PAGO_ACCESS_TOKEN`, `MERCADO_PAGO_WEBHOOK_SECRET`,
   `APP_BASE_URL` e `GEMINI_API_KEY` (ver `.env.example` do projeto).
3. **Redeploy** (variável nova só vale em deploy novo). Promover para
   produção pelo fluxo já conhecido (pode pedir código do autenticador
   de quem for dono da conta Vercel).

### Se a loja for para a VPS

Preencher o arquivo `.env` na VPS com os mesmos valores
(ver `VPS_CLIENTE.md` e o `.env.example` desta pasta) e reiniciar
os containers.

## 7. Testar antes de apontar o domínio

No endereço de teste (preview da Vercel ou IP/subdomínio da VPS):

- [ ] Loja abre e mostra os produtos com estoque.
- [ ] Cadastro de cliente novo e login funcionam.
- [ ] `/admin` entra com o administrador criado no passo 4.
- [ ] Pedido de teste completo (site → PDV → concluir), estoque baixou.
- [ ] Pedido manual no PDV e comanda imprimindo.
- [ ] WhatsApp da loja, impressora e opções de entrega reconfigurados
      em Configurações (ou importados — ver `EXPORTAR_DADOS.md`).
- [ ] Equipe criada em Equipe e perfis, cada papel com seu menu.

Só depois disso apontar o domínio (`DNS_DOMINIO.md`).

## 8. Depois da virada

- Manter o Supabase antigo do Gleison **parado, sem apagar**, por
  alguns dias como backup/rollback.
- Conferir no painel do cliente: uso do plano, backups e membros
  com acesso (tirar quem não precisa mais).
- Se o Gleison não for mais operar, ele sai da organização e o
  cliente fica dono de tudo: banco, chaves e contas.
