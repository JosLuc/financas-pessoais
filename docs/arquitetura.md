# Arquitetura — Finanças Pessoais

> Documento vivo. Decisões registradas em [`docs/adr/`](adr/).

## 1. Resumo

App web (PWA) de finanças pessoais para **um usuário**, usado no celular. Next.js 16 (App Router, Server Actions) hospedado na **Vercel Hobby**, com **Supabase** (Postgres + Auth + RLS, `sa-east-1`) como banco e identidade. Lançamentos entram por três fontes — **manual**, **NFC-e por QR Code** (página pública da SEFAZ) e **Open Finance** (Meu Pluggy) — e são deduplicados antes de alimentar o painel do mês com indicadores e dicas por regras.

### Características de arquitetura priorizadas

1. **Segurança e privacidade** (dados financeiros, LGPD).
2. **Integridade dos dados** (sem despesa contada em dobro — [ADR 0002](adr/0002-deduplicacao-nfce-open-finance.md)).
3. **Custo zero** e **nada para operar**.
4. **Usabilidade no celular** (scan rápido no caixa).
5. **Simplicidade de manutenção** por uma pessoa.

Não priorizados agora: escala, alta disponibilidade, multi-tenant.

## 2. C4 — Contexto

```mermaid
C4Context
  title Finanças Pessoais — Contexto
  Person(user, "Usuário", "Usa no celular: lança gastos, escaneia cupons, vê o painel do mês")
  System(app, "Finanças Pessoais", "PWA Next.js + Supabase")
  System_Ext(sefaz, "Portal NFC-e da SEFAZ", "Página pública de consulta da nota (*.gov.br), ex.: SEFAZ-SP")
  System_Ext(pluggy, "Meu Pluggy / Pluggy API", "Agregador Open Finance (dados do próprio usuário)")
  System_Ext(banks, "Bancos / cartões", "Instituições participantes do Open Finance Brasil")
  System_Ext(email, "E-mail do usuário", "Recebe link de confirmação do Supabase Auth")

  Rel(user, app, "Usa", "HTTPS")
  Rel(app, sefaz, "Busca página da nota pela URL do QR", "HTTPS GET, allowlist SEFAZ/NFC-e *.<uf>.gov.br")
  Rel(app, pluggy, "Lista contas e transações", "HTTPS REST, X-API-KEY")
  Rel(pluggy, banks, "Coleta dados com consentimento", "Open Finance")
  Rel(app, email, "Envia confirmação de cadastro", "SMTP do Supabase")
```

## 3. C4 — Contêineres

```mermaid
C4Container
  title Finanças Pessoais — Contêineres
  Person(user, "Usuário", "Navegador do celular (PWA)")

  System_Boundary(vercel, "Vercel (Hobby)") {
    Container(web, "Front-end", "React 19 / RSC + Client Components", "Painel, formulários, leitor de QR (@zxing/browser) via câmera")
    Container(proxy, "Proxy", "src/proxy.ts", "Renova sessão Supabase em cookies; redireciona não logados para /login")
    Container(actions, "Server Actions", "Node.js — src/app/(app)/actions.ts", "Lançamentos, renda, importNfce, syncOpenFinance; zod; requireUser()")
    Container(lib, "Domínio (módulos puros)", "TypeScript — src/lib", "nfce, dedupe, insights, categorize, money, pluggy")
  }

  System_Boundary(supa, "Supabase (sa-east-1)") {
    Container(auth, "Supabase Auth", "GoTrue", "E-mail + senha; confirmação por link (/auth/confirm)")
    ContainerDb(db, "Postgres", "PostgREST + RLS", "transactions, income_sources, receipts, receipt_items")
  }

  System_Ext(sefaz, "SEFAZ NFC-e", "*.gov.br")
  System_Ext(pluggy, "Pluggy API", "api.pluggy.ai")

  Rel(user, web, "HTTPS")
  Rel(web, proxy, "Toda requisição")
  Rel(web, actions, "Server Actions (POST)")
  Rel(actions, lib, "Chama")
  Rel(actions, db, "Consultas com sessão do usuário", "supabase-js, chave publishable + JWT")
  Rel(proxy, auth, "getUser()")
  Rel(actions, auth, "signIn / signUp / getUser")
  Rel(lib, sefaz, "fetchSefazPage()", "redirect manual, timeout 10 s, máx. 2 MB")
  Rel(lib, pluggy, "fetchPluggyData(): /auth, /accounts, /v2/transactions (cursor)", "timeout 15–20 s")
```

**Camadas de autorização (defesa em profundidade):**

1. `src/proxy.ts` — sem sessão → `/login` (exceto `/login` e `/auth`).
2. `requireUser()` (`src/lib/supabase/server.ts`) — exige usuário **e** e-mail em `ALLOWED_EMAILS`.
3. **RLS** no Postgres — políticas `own_select/insert/update/delete` com `(select auth.uid()) = user_id` em todas as tabelas; `user_id` tem default `auth.uid()`.

## 4. Fluxo: importação de NFC-e por QR Code com deduplicação

```mermaid
sequenceDiagram
  autonumber
  actor U as Usuário (celular)
  participant W as PWA (leitor QR)
  participant A as Server Action importNfce
  participant DB as Supabase Postgres (RLS)
  participant S as SEFAZ (*.gov.br)

  U->>W: Aponta a câmera para o QR do cupom
  W->>A: raw = URL do QR (até 2000 chars)
  A->>A: extractAccessKey + DV módulo 11 + decodeAccessKey (modelo 65/55)
  alt chave inválida
    A-->>W: error "chave de acesso inválida"
  end
  A->>DB: receipts where access_key = chave
  alt já importada
    A-->>W: duplicate "Nada foi duplicado"
  end
  opt URL passa na allowlist (SEFAZ/NFC-e *.<uf>.gov.br, sem IP/porta/credenciais)
    A->>S: GET (redirect manual, cada salto revalidado, timeout 10 s)
    S-->>A: HTML
    A->>A: parseNfceHtml (cheerio): emitente, CNPJ, data, total, itens
  end
  alt sem data ou total (SEFAZ fora/layout diferente)
    A-->>W: needs_info (sugere data pela chave AAMM)
    U->>W: Confirma data e total
    W->>A: reenvia com date/total/issuer
  end
  A->>DB: findCandidates (data ±3 dias, valor ±1 centavo)
  A->>A: findLikelyDuplicate (despesa, fonte ≠ nfce, mais próxima)
  alt encontrou transação (Open Finance/manual)
    Note over A,DB: vincula — não cria transação nova
  else não encontrou
    A->>DB: insert transactions (source=nfce, external_id=chave)
    Note over DB: 23505 → duplicate
  end
  A->>DB: insert receipts (transaction_id)
  alt falhou
    A->>DB: delete transaction criada (compensação)
  end
  A->>DB: insert receipt_items (até 500)
  A-->>W: created | linked (+ n itens)
```

O sync de Open Finance (`syncOpenFinance`) é o espelho: busca 90 dias no Pluggy, ignora ids já vistos (`external_id`), pula despesas que casam com nota/manual e faz `upsert ... ignoreDuplicates`.

## 5. Modelo de dados

Valores sempre em **centavos (`bigint`)**; datas de competência em `date`. Todas as tabelas têm `user_id uuid default auth.uid()` → `auth.users ON DELETE CASCADE` e RLS ligada.

```mermaid
erDiagram
  AUTH_USERS ||--o{ INCOME_SOURCES : possui
  AUTH_USERS ||--o{ TRANSACTIONS : possui
  AUTH_USERS ||--o{ RECEIPTS : possui
  TRANSACTIONS |o--o{ RECEIPTS : "vinculada a (SET NULL)"
  RECEIPTS ||--o{ RECEIPT_ITEMS : "contém (CASCADE)"

  INCOME_SOURCES {
    uuid id PK
    uuid user_id FK
    text name "1..80"
    bigint amount_cents ">0"
    bool active
    timestamptz created_at
  }
  TRANSACTIONS {
    uuid id PK
    uuid user_id FK
    date occurred_on
    text description "1..200"
    bigint amount_cents ">0"
    text kind "expense|income|transfer"
    text category "default Outros"
    text source "manual|nfce|open_finance|import"
    text external_id "chave NFC-e ou id Pluggy"
    text merchant_cnpj
    timestamptz created_at
  }
  RECEIPTS {
    uuid id PK
    uuid user_id FK
    char44 access_key "UNIQUE(user_id, access_key)"
    text issuer_name
    text issuer_cnpj
    date issued_on
    bigint total_cents
    text url
    uuid transaction_id FK
  }
  RECEIPT_ITEMS {
    uuid id PK
    uuid user_id FK
    uuid receipt_id FK
    text description
    numeric quantity
    text unit
    bigint unit_price_cents
    bigint total_cents
  }
```

**Índices e constraints relevantes**

- `transactions_user_date (user_id, occurred_on desc)` — painel do mês e janela de dedupe.
- `transactions_external_uniq unique (user_id, source, external_id)` — constraint completa (não parcial): idempotência NFC-e/Open Finance e alvo do `upsert onConflict` do PostgREST (ver ADR 0002).
- `receipts UNIQUE (user_id, access_key)`; `receipts_tx (transaction_id)`; `receipts_transaction_uniq (transaction_id) WHERE transaction_id IS NOT NULL` (uma nota por transação); `receipt_items_receipt (receipt_id)`.

**Recomendação:** versionar o schema em `supabase/migrations/` (Supabase CLI) — hoje ele existe só no projeto remoto.

## 6. Segurança e LGPD

Dados financeiros revelam hábitos, saúde (farmácia), localização (estabelecimentos) e renda — tratar como **sensíveis**.

| Tema | Como está / regra |
|---|---|
| Autenticação | Supabase Auth (e-mail + senha ≥ 8, confirmação por e-mail via `/auth/confirm`). |
| Cadastro | `ALLOWED_EMAILS` bloqueia e-mails estranhos no app. **Após criar o usuário, desligar "Allow new users to sign up" no Supabase Auth** — a API do Auth é pública e aceitaria cadastros diretos, que ficariam vazios por causa da RLS, mas é superfície desnecessária. |
| `ALLOWED_EMAILS` vazio | **Fail closed:** em produção (`NODE_ENV=production`) ninguém entra; só em desenvolvimento libera qualquer usuário autenticado. Link de confirmação usa `SITE_URL` (obrigatório em produção), nunca o header Origin. |
| Autorização | RLS em todas as tabelas (`auth.uid() = user_id`). O servidor usa **só a chave publishable** + JWT do usuário. A chave **`service_role` nunca é usada** nem configurada. |
| Segredos | `PLUGGY_CLIENT_SECRET` só em variáveis de ambiente do servidor (Vercel), nunca com prefixo `NEXT_PUBLIC_`. `.env.local` fora do Git. |
| SSRF | `isAllowedSefazUrl`: só http(s), host `*.<uf>.gov.br` de uma das 27 UFs com rótulo de fazenda/NFC-e (`sefaz*`, `fazenda`, `sefa`, `sef`, `sefin`, `set`, `sat`, `nfce`, `nfe`, `dfe`, `svrs`, `receita`), sem `localhost`, sem IP literal, sem credenciais, portas 80/443; redirects manuais revalidados (máx. 3); timeout 10 s; corpo lido em streaming com corte rígido em 2 MB. |
| Entrada | zod em todas as Server Actions; limites de tamanho (raw 2000, descrição 200, itens 500). |
| Em trânsito / repouso | HTTPS (Vercel/Supabase); Postgres criptografado em repouso pelo provedor. |
| Minimização | Não armazenar número de cartão, saldo ou dados de conta que não são usados; NFC-e guarda só emitente, itens, total. CPF do consumidor (se aparecer na página) **não** é extraído. |
| Direitos do titular | Exclusão: `ON DELETE CASCADE` a partir de `auth.users` apaga tudo. Exportação CSV prevista (Fase 2). |
| IA (Fase 3) | Enviar ao modelo **apenas resumo mensal agregado e anonimizado** (totais por categoria, sem descrições, CNPJs ou nomes). |
| Backups | Free tier do Supabase não tem PITR; fazer `pg_dump` periódico (ex.: GitHub Action mensal para storage privado) ou exportar CSV. |

## 7. Riscos

| Risco | Impacto | Prob. | Mitigação |
|---|---|---|---|
| **Layout da página da SEFAZ varia por estado** (parser usa `#tabResult`, `.txtTit`, `.Rqtd`, `.RvlUnit`, `.totalNumb`) | Itens/total não lidos | Média | Fallback `needs_info` (usuário confirma data/total); fixtures HTML por UF (AM primeiro) nos testes; parser por UF quando necessário. |
| **SEFAZ fora do ar / lenta / bloqueando datacenter** | Import sem itens | Média | Timeout 10 s + fallback manual; guardar `url` para reprocessar itens depois. |
| **Pluggy free tier**: limites de uso e **consentimento Open Finance expira a cada 12 meses** | Sync para de trazer dados | Alta (anual) | Mostrar "última sincronização" e erro claro; lembrete de renovação no app; janela de 90 dias recupera lacunas curtas. |
| Termos do Meu Pluggy mudam (API pessoal gratuita) | Perda do Open Finance | Baixa-média | Importação OFX/CSV (Fase 2) como plano B. |
| **Vercel Hobby é apenas para uso não comercial** | Violação de termos se virar produto | Baixa | Uso pessoal; migrar para Pro se houver monetização. |
| Supabase free pausa após ~7 dias sem uso; 500 MB | App "fora" até reativar | Média | Ping semanal agendado; dados de 1 usuário cabem com folga. |
| Timeout de função na Vercel durante sync grande | Sync incompleto | Baixa | Janela de 90 dias; `GET /v2/transactions` com paginação por cursor (`next`/`after`, 500 por página), máx. 50 páginas por conta com erro explícito se atingir; upsert idempotente permite repetir. |
| Dedupe heurística funde compras legítimas iguais | Gasto subnotificado | Baixa-média | Só cruza fontes diferentes; mostrar vínculo e permitir desfazer; considerar CNPJ. |
| Import NFC-e não atômico | Registro órfão | Baixa | Compensação atual; mover para função Postgres transacional (`rpc`). |
| `upsert onConflict` × índice parcial | Sync Open Finance falha com 42P10 | Média | Trocar por constraint UNIQUE não parcial antes de ativar o Pluggy. |

## 8. Estratégia de qualidade

- **Unitários (Vitest)** nos módulos puros de `src/lib` (`npm test`): DV da chave, extração de chave, allowlist SSRF, parser com fixtures HTML, dedupe, insights, categorização, dinheiro.
- **Testes de RLS** (fitness function): com dois usuários de teste, garantir que um não lê/escreve dados do outro.
- **CI** (GitHub Actions): `lint`, `tsc --noEmit`, `test`, `build` obrigatórios; previews por PR na Vercel.
- **Observabilidade**: logs de função da Vercel; registrar falhas de SEFAZ/Pluggy com UF/status (sem dados pessoais).

## 9. Roadmap

### Fase 1 — MVP (atual)
- Login restrito (Supabase Auth + `ALLOWED_EMAILS` + RLS); PWA instalável.
- Fontes de renda, lançamentos manuais com categorização automática e aviso de duplicata.
- Painel do mês com indicadores (taxa de poupança, desejos, moradia, dívidas) e dicas por regras.
- Importação de NFC-e por QR com itens, fallback manual e vínculo com transação existente.
- **Pronto quando:** o usuário usa por 1 mês inteiro sem planilha paralela; testes de `src/lib` verdes; signups desligados no Supabase.

### Fase 2 — Open Finance de verdade + importação de arquivos
- Ativar Meu Pluggy em produção (corrigir constraint de `external_id`; tela de "última sincronização"; aviso de renovação de consentimento).
- Importação **OFX/CSV** (extrato e fatura) com `source='import'` e a mesma dedupe.
- Exportação CSV; schema versionado em `supabase/migrations/`; testes de RLS no CI.
- **Pronto quando:** um mês inteiro conciliado automaticamente com < 5% de ajustes manuais.

### Fase 3 — Dicas com IA (Claude API)
- Gerar um **resumo mensal anonimizado** (totais por categoria, variação mês a mês, taxa de poupança — sem descrições, CNPJs ou nomes) e pedir ao Claude dicas personalizadas, guardadas por mês (1 chamada/mês, custo de centavos).
- Chave da API só no servidor; botão explícito "gerar dicas" (consentimento); fallback para as dicas por regras.
- **Pronto quando:** dicas de IA aparecem ao lado das de regras e nenhum dado identificável sai do servidor.

### Fase 4 — Metas, orçamento e alertas
- **Orçamento por categoria** (limite mensal, barra de progresso).
- **Metas** (valor, prazo, aporte mensal sugerido — reutilizar `futureValue`).
- **Tracker de reserva de emergência** (meta = N meses de despesas essenciais).
- **Alertas** (estouro de orçamento, assinatura nova, tarifa bancária) — avaliar Web Push no PWA vs. e-mail; reavaliar app nativo só se push no iOS for insuficiente.
- **Pronto quando:** orçamento do mês é definido e acompanhado no app, com pelo menos um canal de alerta funcionando.
