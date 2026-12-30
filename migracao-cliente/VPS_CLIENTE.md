# VPS do cliente — loja rodando no servidor dele

Objetivo: rodar a loja (site + admin + API) numa VPS do cliente,
saindo da Vercel e da DNS do Gleison.

## Antes de tudo: onde fica o banco?

A loja depende do Supabase (login, regras RLS, funções do banco).
Um Postgres puro **não** substitui isso sem reescrever o sistema.
Então são duas opções reais:

- **Opção 1 — VPS para a loja + Supabase do cliente na nuvem
  (recomendada).** A VPS roda só o aplicativo; banco e login ficam
  no Supabase criado em `SUPABASE_CLIENTE.md`. Simples, com backup
  e manutenção do lado do Supabase.
- **Opção 2 — Tudo na VPS, com Supabase auto-hospedado.** É possível
  (o Supabase é open source e roda em Docker), mas é pesado: vários
  serviços, exige VPS maior, backup, atualização e monitoramento por
  conta própria. Só vale se o cliente exigir que nenhum dado saia do
  servidor dele. Nesse caso, seguir a documentação oficial de
  self-hosting do Supabase e depois os mesmos passos de
  `SUPABASE_CLIENTE.md` (SQL, admin, chaves) apontando para a
  instalação local. Este kit detalha a Opção 1.

## Requisitos mínimos da VPS (Opção 1)

- 2 vCPU, **2 GB de RAM** (4 GB dá folga), 20 GB de disco SSD.
- Ubuntu LTS atual, acesso SSH com chave (sem senha root exposta).
- IP público fixo e domínio do cliente apontando para ele
  (ver `DNS_DOMINIO.md`).
- Portas 80 e 443 abertas (o resto fechado no firewall).

## Passo a passo

### 1. Preparar o servidor

```bash
# atualizar o sistema
sudo apt update && sudo apt upgrade -y

# instalar Docker (script oficial) e o plugin compose
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER   # sair e entrar de novo no SSH depois

# firewall básico
sudo ufw allow OpenSSH
sudo ufw allow 80
sudo ufw allow 443
sudo ufw enable
```

### 2. Baixar o código

```bash
git clone https://github.com/gabiconnor18-ship-it/CAPIT-O.git capitao
cd capitao
git checkout fix/backend-supabase-auth   # branch que está em produção
```

(Se o repositório passar para a conta do cliente, clonar de lá.
O `Dockerfile` da raiz já está pronto: builda o site e o servidor
e expõe a porta 3000.)

### 3. Configurar as variáveis

```bash
cp migracao-cliente/.env.example .env
nano .env    # preencher com os valores do Supabase do cliente
chmod 600 .env
```

Preencher conforme `SUPABASE_CLIENTE.md` passo 5. Nunca mandar o
`.env` preenchido no chat nem commitar no Git.

⚠️ **Detalhe importante do build:** as variáveis `VITE_*` são
embutidas no site **durante o build** da imagem. Se trocar de banco
depois, é preciso rebuildar a imagem (`docker compose up -d --build`),
não só reiniciar. O `docker-compose.yml` desta pasta já passa essas
variáveis como argumentos de build a partir do `.env`, mas o
`Dockerfile` atual ainda **não declara** esses argumentos — sem o
ajuste abaixo o site sobe sem as chaves públicas e o login não
funciona. No dia da migração, adicionar no estágio de build do
`Dockerfile`, logo depois de `WORKDIR /app`:

```dockerfile
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
```

(Só a chave `anon`, que é pública. A `service_role` nunca entra na
imagem: ela vai só no `.env` em tempo de execução.)

### 4. Subir a loja com HTTPS

Copiar o `docker-compose.yml` desta pasta para a raiz do projeto na
VPS (ele sobe a loja + Caddy, que cuida do certificado HTTPS
automático do domínio do cliente):

```bash
cp migracao-cliente/docker-compose.yml .
# editar o domínio dentro do docker-compose.yml (trocar loja.exemplo.com.br)
docker compose up -d --build
docker compose ps
docker compose logs -f loja   # conferir se subiu sem erro
```

Pré-requisito: o DNS do domínio já apontando para o IP da VPS
(`DNS_DOMINIO.md`), senão o Caddy não consegue emitir o certificado.

Conferir: abrir `https://DOMINIO-DO-CLIENTE` e
`https://DOMINIO-DO-CLIENTE/admin`.

### 5. Testar igual ao caminho Supabase

Repetir o checklist de testes do passo 7 de `SUPABASE_CLIENTE.md`
(pedido completo, PDV, comanda/impressora, WhatsApp, perfis, PIX).
A impressora continua sendo a do computador da loja, com o admin
aberto nele — a VPS não muda isso.

## Backup automático

Na Opção 1, os dados moram no Supabase do cliente (backup conforme o
plano dele). Na VPS, guardar:

- O arquivo `.env` (cópia segura fora do servidor, com o cliente).
- O `docker-compose.yml` com o domínio ajustado.
- Exportação periódica dos dados (`EXPORTAR_DADOS.md`) — agendar
  com `cron` na VPS ou fazer manual toda semana no começo.

Exemplo de cron para reiniciar a loja se travar e limpar imagens
antigas (opcional, revisar antes de ativar):

```cron
# domingo 4h: limpa imagens Docker não usadas
0 4 * * 0 docker image prune -f
```

Os containers já sobem sozinhos após reboot (`restart: unless-stopped`
no compose).

## Atualizar a loja depois

```bash
cd capitao
git pull
docker compose up -d --build
docker compose logs -f loja
```

Se a atualização trouxer SQL novo, rodar o arquivo indicado no SQL
Editor do Supabase do cliente **antes** de subir a versão nova
(os arquivos de SQL do projeto são idempotentes).

## Rollback

- Versão nova com problema: `git checkout <commit-anterior>` e
  `docker compose up -d --build` de novo.
- Problema maior: reapontar o DNS para a estrutura antiga do Gleison
  (enquanto ela existir) — ver `DNS_DOMINIO.md`.
- Banco: restaurar do backup do Supabase do cliente ou reimportar a
  exportação (`EXPORTAR_DADOS.md`). Por isso exportar antes de mexer.

## Cuidados contínuos

- Atualizar Ubuntu e Docker regularmente (`apt upgrade`).
- Não expor porta 3000 direto na internet: quem responde é o Caddy
  nas portas 80/443 (o compose já faz isso).
- SSH só com chave; trocar a senha do servidor se alguém sair da equipe.
- Monitorar disco e memória (`df -h`, `free -h`) nas primeiras semanas.
