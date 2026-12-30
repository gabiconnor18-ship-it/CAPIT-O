# Domínio e DNS do cliente

Objetivo: a loja responder no domínio do cliente, saindo da DNS do
Gleison (`connorprogramacao.com.br` continua dele; o cliente usa o
domínio dele).

> Só apontar o domínio **depois** que a loja nova estiver testada no
> endereço de teste. Domínio é a última etapa, não a primeira.

## Antes de mexer

1. Anotar/fotografar os registros DNS atuais do domínio do cliente
   (para poder voltar atrás).
2. Se o domínio já tiver e-mail (registros MX), **não apagar** MX,
   TXT de SPF/DKIM/DMARC nem outros registros que não sejam os do
   site. Mexer só nos registros do site (A/CNAME do `@` e do `www`).
3. Baixar o TTL dos registros do site para 300 (5 min) um dia antes,
   se o painel permitir — a troca e o rollback ficam rápidos.

## Caminho A — loja na Vercel

1. No projeto Vercel: **Settings > Domains > Add**, digitar o domínio
   do cliente (ex. `lojadocliente.com.br` e `www.lojadocliente.com.br`).
2. A Vercel mostra os registros exatos para criar. Em geral é:
   - `A` no `@` apontando para o IP que a Vercel indicar;
   - `CNAME` no `www` apontando para o endereço `*.vercel-dns-*.com`
     que a Vercel indicar.
   Usar **os valores que a tela mostrar**, não valores de memória.
3. Criar esses registros no painel onde o domínio do cliente está
   (Registro.br, Cloudflare, Hostinger etc.), removendo registros
   antigos conflitantes do `@`/`www`.
4. Voltar na Vercel e aguardar **Valid Configuration** e o certificado
   SSL ser gerado (automático). Enquanto estiver "Generating SSL
   Certificate", o HTTPS pode falhar — é só aguardar e atualizar.
5. Definir qual é o principal (com ou sem `www`) e deixar o outro
   redirecionando, como hoje (`www` principal, raiz redireciona).

## Caminho B — loja na VPS

1. No painel de DNS do domínio do cliente, criar:
   - `A` no `@` → IP público da VPS;
   - `A` no `www` → mesmo IP (ou `CNAME` `www` → domínio raiz).
2. Remover registros antigos conflitantes do `@`/`www`, sem tocar
   em MX/TXT de e-mail.
3. Com o DNS propagado, subir os containers (`VPS_CLIENTE.md`):
   o Caddy emite o certificado HTTPS sozinho (Let's Encrypt) na
   primeira requisição. Se o certificado falhar, quase sempre é DNS
   ainda propagando ou porta 80/443 fechada no firewall da VPS.
4. Conferir `https://DOMINIO` e `https://DOMINIO/admin` com cadeado.

## Propagação: quanto demora

- Com TTL baixo: minutos. Com TTL alto: pode levar algumas horas.
- Conferir em https://dnschecker.org ou com `nslookup DOMINIO`.
- Durante a propagação, parte dos visitantes vê a loja antiga e
  parte a nova — por isso migrar em horário de pouco movimento e
  congelar vendas/estoque na janela da troca.

## Depois que apontar

- [ ] Site abre no domínio do cliente com HTTPS válido.
- [ ] `/admin` entra e o PDV carrega os pedidos do banco novo.
- [ ] Pedido de teste completo no domínio definitivo.
- [ ] Atualizar `APP_BASE_URL` (Vercel ou `.env` da VPS) para o
      domínio novo e o webhook do Mercado Pago, se o PIX estiver
      ativo: `https://DOMINIO/api/webhooks/mercado-pago`.
- [ ] Atualizar o link da loja onde estiver divulgado (WhatsApp,
      Instagram, Google) para o domínio do cliente.

## Rollback (voltar atrás)

Se algo der errado depois da troca:

1. Reapontar os registros `@`/`www` para os valores antigos anotados
   no início (estrutura do Gleison, que continua de pé durante a
   transição).
2. Aguardar propagação (rápida se o TTL estiver baixo).
3. Corrigir o problema no endereço de teste e repetir a virada
   em outro horário.

Só desligar a estrutura antiga do Gleison (banco, Vercel e DNS dele)
dias depois da virada, com a loja do cliente validada e backup feito.
