# Checklist da migração — dia de jogar para o cliente

Usar no dia em que o Gleison falar "estou jogando na VPS do meu
cliente" (ou no Supabase do cliente). Marcar cada item; só avançar
com o anterior conferido. Detalhes em cada arquivo do kit.

## O que pedir ao cliente antes (sem senha no chat)

- [ ] Conta Supabase dele criada (e convite para o Gleison operar,
      se for o caso) — ele cria, não compartilha a senha.
- [ ] Domínio dele e acesso ao painel de DNS (ele loga e compartilha
      a tela, ou convida como usuário — sem mandar senha no chat).
- [ ] Se for VPS: servidor contratado por ele, IP, e acesso SSH por
      chave ou usuário criado para a instalação.
- [ ] Se for Vercel: conta dele (ou decisão de manter na do Gleison
      por enquanto e transferir depois).
- [ ] Conta Mercado Pago dele, se for ativar o PIX já na virada.
- [ ] Número de WhatsApp oficial da loja e dados da loja (endereço/
      horário de retirada, prazos, política de troca).
- [ ] Quem vai ser administrador, gerente e atendente (nome e e-mail
      de cada um; a senha inicial cada um define/troca depois).
- [ ] Decisão: levar histórico de pedidos ou começar zerado?
      Levar catálogo atual ou recomeçar? (`EXPORTAR_DADOS.md`)

## Preparação (antes do dia)

- [ ] Exportação dos dados atuais feita e guardada com data.
- [ ] Totais da origem anotados (produtos, estoque, valor).
- [ ] TTL do DNS do domínio do cliente baixado (se possível).
- [ ] Horário da virada combinado (pouco movimento, loja pausada).
- [ ] Estrutura antiga do Gleison intacta (é o rollback).

## Banco do cliente (`SUPABASE_CLIENTE.md`)

- [ ] Projeto Supabase do cliente criado (região São Paulo).
- [ ] `SUPABASE_SETUP.sql` completo executado sem erro.
- [ ] Produtos/estoque importados e totais conferindo.
- [ ] Configurações importadas ou prontas para reconfigurar.
- [ ] Administrador criado e promovido (`admins` com 1 admin ativo).

## Loja no destino, em endereço de teste

Escolher um: Vercel (`SUPABASE_CLIENTE.md` passo 6) ou
VPS (`VPS_CLIENTE.md`, incluindo o ajuste de `ARG VITE_*` no
`Dockerfile`).

- [ ] Variáveis novas cadastradas (chaves do cliente, coladas direto
      no painel/`.env`, nada no chat).
- [ ] Deploy/containers no ar sem erro nos logs.
- [ ] Loja abre no endereço de teste com os produtos certos.

## Testes no endereço de teste

- [ ] Cadastro de cliente novo + login.
- [ ] Pedido pelo site completo: carrinho, CPF na nota sim/não,
      observação, retirada e entrega, pagar na entrega.
- [ ] Pedido aparece no PDV com origem certa; comanda imprime
      (impressora do computador da loja, admin aberto nele).
- [ ] Automação de comanda ligada e imprimindo pedido novo.
- [ ] Pedido manual de balcão e de delivery no PDV.
- [ ] Cancelamento testado com gerente/admin (atendente não cancela)
      e estoque estornado.
- [ ] Estoque baixou certo e não ficou negativo.
- [ ] WhatsApp da loja aparece e abre conversa no número certo.
- [ ] Equipe criada: atendente, gerente e admin, cada um com seu menu.
- [ ] PIX (se ativado): QR real gerado, pagamento de teste confirmado
      pelo webhook, cashback creditado só após pagar.
- [ ] Chat/atendimento: cliente manda, loja responde no admin.

## Virada do domínio (`DNS_DOMINIO.md`)

- [ ] Registros DNS antigos do cliente anotados/fotografados.
- [ ] Registros do site apontados (Vercel ou IP da VPS), MX/TXT de
      e-mail preservados.
- [ ] HTTPS válido no domínio do cliente (cadeado, sem erro).
- [ ] `APP_BASE_URL` e webhook do Mercado Pago atualizados.
- [ ] Pedido de teste completo **no domínio definitivo**.
- [ ] Links divulgados atualizados (WhatsApp, Instagram, Google).

## Depois da virada

- [ ] Acompanhar os primeiros pedidos reais no PDV.
- [ ] Backup/exportação guardada; rotina de backup combinada.
- [ ] Estrutura antiga do Gleison mantida parada por alguns dias
      (rollback), só desligar depois com tudo validado.
- [ ] Acessos revisados: quem tem conta no Supabase/Vercel/VPS/DNS
      do cliente; Gleison sai do que não for mais operar.
- [ ] Cliente com as senhas e contas dele guardadas por ele
      (gerenciador de senhas), nada compartilhado no chat.
