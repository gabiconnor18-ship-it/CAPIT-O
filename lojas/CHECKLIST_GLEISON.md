# Checklist — subir a Capitão Embalagens nas plataformas

## Já pronto (jarves)
- [x] Loja instalável (PWA): manifest, ícones, service worker seguro — cliente instala na tela inicial sem loja de aplicativos
- [x] Ícone Google Play 512×512 e feature graphic 1024×500 (`lojas/assets/`)
- [x] Ícone Apple 1024×1024 sem transparência (`lojas/assets/`)
- [x] Textos pt-BR das duas lojas (`TEXTOS_LOJAS.md`)
- [x] Rascunho da política de privacidade (`PRIVACIDADE.md`) — falta publicar em URL pública

## Só você pode fazer, Gleison
1. **Google Play Console** — https://play.google.com/console
   - Conta de desenvolvedor: **US$ 25, pagamento único**
   - Verificação de identidade (documento) — pode levar alguns dias
2. **Apple Developer Program** — https://developer.apple.com/programs
   - **US$ 99 por ano**
   - Verificação de identidade; conta individual ou empresa
3. Completar os campos entre colchetes em `PRIVACIDADE.md` e `TEXTOS_LOJAS.md`
   (contato oficial da loja; CNPJ se for usar) e me passar pra eu publicar a política.

## Depois das contas (jarves faz)
- **Android:** gerar o pacote TWA (Trusted Web Activity) da loja, com assinatura e arquivo de verificação de domínio (assetlinks) — sobe direto no Play Console.
- **iOS:** gerar o app wrapper (Capacitor) com os ícones e telas, enviar para revisão da Apple. Atenção: a Apple pode pedir funções nativas além do site (notificações, etc.) — tratamos na revisão se pedirem.
- Screenshots das lojas a partir da loja real (celular), ficha, classificação etária e formulários de privacidade de dados das duas plataformas.

## Custos resumidos
- Google Play: US$ 25 uma vez
- Apple: US$ 99/ano
- Sem esses pagamentos não dá pra publicar nas lojas oficiais; o PWA instalável já funciona de graça pelo link.
