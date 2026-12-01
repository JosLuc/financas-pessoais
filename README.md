# Finanças Pessoais

> **English summary.** A mobile-first personal-finance PWA for Brazil, built with **Next.js 16 (App Router, React Server
> Components, Server Actions, Cache Components/PPR)**, **React 19**, **Tailwind CSS v4** and **Supabase (Postgres + Auth +
> Row Level Security)**, deployed on **Vercel**. It merges four data sources — manual entries, **Open Finance** (Pluggy),
> **OFX/CSV bank statements** and **NFC-e receipts** read from the QR code (scraping the public SEFAZ page behind an SSRF
> allowlist) — and **de-duplicates them so no purchase is counted twice**. On top of the ledger it runs a pure-TypeScript
> **cash-flow engine that understands credit-card cycles** (closing date, due date, the day you actually pay), loans and
> store installment plans ("carnês"), recurring bills and goals, and turns it into a prioritized action plan ("you can
> still spend R$ X on card Y until it closes on day 18"). Security is defense-in-depth: RLS on every table with composite
> foreign keys, a fail-closed e-mail allowlist, strict CSP/security headers, HttpOnly session cookies, **no `service_role`
> key anywhere**, and DoS limits in the OFX parser. **516 automated tests** (Vitest, 24 files). The project was built with
> a team of specialized AI agents (architect, backend, frontend, personal-finance specialist, code reviewer), with
> architecture decisions recorded as ADRs.

---

## Que problema resolve

Planilhas e apps de finanças costumam falhar em três pontos para quem vive no cartão de crédito no Brasil:

1. **Dados espalhados** — parte dos gastos está no banco (Open Finance), parte em extratos OFX/CSV, parte em cupons
   fiscais e parte só na cabeça. Juntar tudo costuma **contar a mesma compra duas vezes**.
2. **O mês real é o ciclo do cartão**, não o mês civil. A pergunta que importa é *"quanto ainda posso gastar no cartão
   até o fechamento sem faltar dinheiro no dia em que pago a fatura?"*.
3. **Parcelamentos fora da fatura** (empréstimos, carnês de loja) e **contas fixas** somem do radar até vencerem.

Este app é **manual-first** (funciona sem nenhuma integração) e trata as integrações como fontes adicionais que passam
pela mesma deduplicação.

## Funcionalidades

- **Lançamentos manuais** com categorização automática por regras (`src/lib/categorize.ts`, ~20 categorias) e aviso de
  possível duplicata.
- **Open Finance via Meu Pluggy** — sincroniza contas, cartões (com datas de fechamento/vencimento), transações
  (`/v2/transactions` com paginação por cursor) e empréstimos; idempotente e com sync automático em segundo plano
  (`after()`), sempre com o JWT do usuário.
- **Importação de extrato OFX/CSV** — parser próprio para OFX 1.x (SGML) e 2.x (XML), CSV com detecção de delimitador,
  formato de data/decimal e colunas; prévia antes de gravar; limites de tamanho, linhas, profundidade e número de tags.
- **NFC-e por QR Code** — a câmera lê o QR (`@zxing/browser`), o servidor busca a página pública da SEFAZ e extrai
  emitente, data, total e **itens**. A URL passa por uma **allowlist anti-SSRF** (`*.<uf>.gov.br` com rótulo de SEFAZ,
  redirects revalidados, 2 MB, timeout).
- **Deduplicação entre fontes** — casamento 1-para-1 por valor (±1 centavo), data (±3 dias) e sentido; uma NFC-e é
  *vinculada* à transação do banco em vez de duplicá-la ([ADR 0002](docs/adr/0002-deduplicacao-nfce-open-finance.md)).
- **Motor de fluxo de caixa por ciclo de cartão** (`src/lib/cashflow.ts`, funções puras) — linha do tempo até o próximo
  salário com renda, contas fixas, faturas (fechadas e estimadas), parcelas e metas; ponto mais baixo do saldo, piso de
  segurança, "gasto livre por dia" e orçamento por cartão.
- **Checkpoints de fechamento** — N dias antes de cada fechamento o app sugere revisar o ciclo, quanto ainda cabe no
  cartão e quando segurar compras grandes (que só entram na fatura seguinte).
- **Empréstimos e carnês** — parcelas fora da fatura, vínculo automático do pagamento no extrato (com "desfazer" que não
  volta), saldo devedor estimado (valor presente) e sugestão de antecipação quando compensa.
- **Contas fixas** — detecção de recorrentes no histórico, materialização mensal idempotente e substituição pelo débito
  real quando ele chega (a despesa conta uma vez).
- **Renda** com dia de pagamento e reconhecimento automático do salário (valor ±1%, dia ±4).
- **Metas e orçamento por categoria**, com aporte mensal sugerido.
- **Insights e plano de ação** — indicadores (50/30/20, moradia, dívidas, taxa de poupança) e ações priorizadas.
- **Exportação** completa dos dados em JSON (portabilidade/LGPD).
- **PWA** instalável, pensado para o celular.

## Arquitetura

### Contêineres (C4 nível 2)

```mermaid
C4Container
  title Finanças Pessoais — contêineres
  Person(user, "Usuário", "Usa no celular: lança gastos, escaneia cupons, acompanha o ciclo do cartão")

  System_Boundary(app, "Finanças Pessoais (Vercel)") {
    Container(web, "Front-end", "React 19, RSC + Client Components, Tailwind v4", "Telas, formulários, leitor de QR via câmera")
    Container(server, "Servidor Next.js 16", "App Router, Server Actions, proxy.ts", "Autorização, validação (zod), sync, importação, scraping da SEFAZ")
    Container(core, "Domínio (src/lib)", "TypeScript puro", "Ciclo do cartão, fluxo de caixa, dedupe, categorização, parsers OFX/CSV, empréstimos")
  }

  System_Boundary(supa, "Supabase") {
    ContainerDb(db, "Postgres", "PostgREST + RLS", "14 tabelas, todas com RLS e FKs compostas (id, user_id)")
    Container(auth, "Auth", "GoTrue", "E-mail e senha; sessão em cookie HttpOnly")
  }

  System_Ext(pluggy, "Meu Pluggy", "Open Finance (somente leitura)")
  System_Ext(sefaz, "SEFAZ (*.gov.br)", "Página pública da NFC-e")

  Rel(user, web, "Usa", "HTTPS")
  Rel(web, server, "Server Actions / RSC", "HTTPS")
  Rel(server, core, "Chama funções puras")
  Rel(server, db, "Consultas com o JWT do usuário", "supabase-js + chave publishable")
  Rel(server, auth, "Login / refresh")
  Rel(server, pluggy, "Sync", "HTTPS, X-API-KEY só no servidor")
  Rel(server, sefaz, "GET com allowlist anti-SSRF", "HTTPS")
```

### Fluxo de dados (ingestão → dedupe → plano)

```mermaid
flowchart LR
  M[Lançamento manual] --> V
  Q[QR da NFC-e] -->|allowlist SSRF| S[Scraper SEFAZ] --> V
  O[Open Finance<br/>Meu Pluggy] --> C[Classificação<br/>salário / transferência própria / categoria] --> V
  F[Extrato OFX/CSV] -->|limites anti-DoS| P[Parser] --> C
  V{Dedupe entre fontes<br/>valor ±1¢, data ±3d, sentido} -->|novo| T[(transactions)]
  V -->|já existe| L[Vincula<br/>NFC-e / recorrente / parcela]
  T --> E[Motor de fluxo de caixa<br/>ciclos de cartão, contas fixas,<br/>parcelas, metas]
  E --> UI[Painel do mês, Cartões,<br/>checkpoints e plano de ação]
```

O domínio fica em `src/lib` como **funções puras** (datas como `YYYY-MM-DD`, dinheiro em centavos inteiros), o que
permite testar o motor de ciclo e a deduplicação sem banco. As telas são Server Components com *Partial Prerendering*
(`cacheComponents`); mutações são Server Actions validadas com `zod`.

Mais detalhes: [docs/arquitetura.md](docs/arquitetura.md) · [ADR 0001 — stack](docs/adr/0001-stack-nextjs-vercel-supabase.md) ·
[ADR 0002 — deduplicação](docs/adr/0002-deduplicacao-nfce-open-finance.md).

## Stack

| Camada | Tecnologia |
|---|---|
| Framework | **Next.js 16** — App Router, React Server Components, Server Actions, `cacheComponents` (PPR), `proxy.ts` |
| UI | **React 19**, **Tailwind CSS v4**, PWA (manifest), `@zxing/browser` para o QR |
| Dados e identidade | **Supabase** — Postgres, Auth, Row Level Security (`sa-east-1`) |
| Integrações | Meu Pluggy (Open Finance), páginas públicas da SEFAZ (`cheerio`) |
| Validação | `zod` |
| Testes | **Vitest** |
| Hospedagem | **Vercel** |

## Segurança

- **RLS em todas as 14 tabelas** (`(select auth.uid()) = user_id` nas quatro operações) e **FKs compostas
  `(id, user_id)`** entre tabelas filhas — uma linha nunca pode apontar para dado de outro usuário, mesmo com bug no app.
  O papel `anon` não tem privilégio em nenhuma tabela.
- **Allowlist fail-closed** (`ALLOWED_EMAILS`): em produção, lista vazia bloqueia todo mundo. Checada no login e em cada
  Server Action (`requireUser()`); cadastro pelo app desativado.
- **Sem `service_role`**: o servidor, inclusive o sync em segundo plano, usa sempre o JWT do próprio usuário.
- **CSP e cabeçalhos** (`src/lib/security-headers.ts`): `default-src 'self'`, `connect-src` derivado de
  `NEXT_PUBLIC_SUPABASE_URL` no build, `frame-ancestors 'none'`, `object-src 'none'`, `Permissions-Policy` (câmera só
  na própria origem), `nosniff`, `Referrer-Policy`, sem `X-Powered-By`.
- **Cookies de sessão HttpOnly**, `Secure` em produção, `SameSite=Lax` — não há cliente Supabase no navegador.
- **SSRF**: a URL do QR só é buscada se o host for uma SEFAZ `*.<uf>.gov.br`, sem credenciais, porta padrão, com
  redirects revalidados, limite de 2 MB e timeout.
- **Parser OFX resistente a DoS**: arquivo ≤ 2 MB, ≤ 5.000 linhas, profundidade ≤ 64 e ≤ 200.000 tags (testado em
  `ofx-dos.test.ts`).
- **Segredos só no servidor** (`server-only` no cliente Pluggy); mensagens de erro de terceiros sanitizadas.
- **Processo de auditoria**: modelo de ameaças STRIDE, checklist de configuração e runbooks em
  [docs/seguranca.md](docs/seguranca.md); revisões de segurança feitas por um agente revisor a cada entrega.

## Testes

```
npx vitest run
 Test Files  24 passed (24)
      Tests  516 passed (516)
```

Os testes cobrem o que mais dói errar em finanças: ciclo do cartão (fechamento em fim de mês, virada de ano, dia de
pagamento depois do vencimento), fluxo de caixa e checkpoints, **contagem em dobro** entre fontes (Open Finance × extrato
× NFC-e × contas fixas × parcelas), reconhecimento de salário, categorização com descrições reais de extrato, parsers
OFX/CSV de vários bancos (fixtures fictícias), limites anti-DoS, allowlist de e-mail, cabeçalhos de segurança, cookies e
o cliente do Pluggy (com `fetch` simulado).

## Processo de engenharia

O app foi desenvolvido com um **time de agentes de IA especializados**, cada um com um papel claro:

| Agente | Responsabilidade |
|---|---|
| Arquiteto | Stack, modelo de dados, ADRs, roadmap e trade-offs |
| Backend | Server Actions, migrations, RLS, integração Pluggy, parsers |
| Frontend | Telas mobile-first, acessibilidade, PWA, leitor de QR |
| Especialista em finanças | Regras de negócio: ciclo do cartão, reserva, dívidas, plano de ação |
| Revisor de código | Revisões priorizadas de cada entrega (bugs, segurança, aderência) |

As revisões pegaram **bugs reais de contagem em dobro** antes de chegarem ao uso — por exemplo, um salário que vinha do
Open Finance *e* do extrato importado, uma conta fixa materializada que continuava contando depois que o débito real do
banco chegava, e um empréstimo cadastrado também como conta fixa. Cada um virou teste de regressão
(`double-count.test.ts`, `review-fixes.test.ts`, `loan-review.test.ts`). Decisões de arquitetura ficam em
[docs/adr/](docs/adr/).

## Rodando localmente

Pré-requisitos: Node.js 20+, npm e um projeto Supabase (o plano gratuito basta).

1. **Banco** — no SQL Editor do Supabase (ou com a Supabase CLI), aplique as migrations **em ordem**:

   ```
   supabase/migrations/20261126000000_init_schema.sql
   supabase/migrations/20261126120000_receipts_one_per_transaction.sql
   supabase/migrations/20261126150000_planning.sql
   supabase/migrations/20261127000000_accounts_items_recategorize.sql
   supabase/migrations/20261127010000_income_recurring_overrides.sql
   supabase/migrations/20261128000000_recurring_payments_dismissed.sql
   supabase/migrations/20261129000000_card_cycles.sql
   supabase/migrations/20261130000000_security_hardening.sql
   supabase/migrations/20261201000000_loans_nicknames.sql
   supabase/migrations/20261201010000_loans_kind.sql
   supabase/migrations/20261202000000_loan_payment_rejections.sql
   ```

   Com a CLI: `supabase link --project-ref <seu-ref>` e `supabase db push`.

2. **Usuário** — crie o usuário em *Authentication → Users* (o cadastro pelo app é desativado) e desligue
   *Allow new users to sign up*.

3. **Variáveis** — `cp .env.example .env.local` e preencha:

   | Variável | Obrigatória | Descrição |
   |---|---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | sim | `https://<project-ref>.supabase.co` |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | sim | Chave publishable (pública; a segurança vem da RLS) |
   | `ALLOWED_EMAILS` | sim em produção | E-mails autorizados, separados por vírgula (fail closed) |
   | `SITE_URL` | não | URL pública, usada nos links de e-mail do Auth |
   | `NEXT_PUBLIC_APP_TIMEZONE` | não | Fuso IANA para "hoje" e datas do banco (padrão `America/Sao_Paulo`) |
   | `PLUGGY_CLIENT_ID` / `PLUGGY_CLIENT_SECRET` | não | Credenciais do Meu Pluggy (o secret fica só no servidor) |

   A chave `service_role` **não** é usada e não deve ser configurada.

4. **Rodar**

   ```bash
   npm ci
   npm run dev        # http://localhost:3000
   ```

   Para testar a câmera no celular use HTTPS (`next dev --experimental-https`) ou um túnel.

### Scripts

| Comando | O que faz |
|---|---|
| `npm run dev` | Servidor de desenvolvimento |
| `npm test` | Testes (`vitest run`) |
| `npm run lint` | ESLint |
| `npm run typecheck` | Gera os tipos de rota (`next typegen`) e roda `tsc --noEmit` |
| `npm run build` / `npm start` | Build e servidor de produção |

### Dados de demonstração

`scripts/seed-demo.ts` popula uma conta **de demonstração** com ~3 meses de dados fictícios: conta corrente, 2 cartões
com ciclos (fechamento/vencimento), salário e renda extra, ~100 lançamentos em várias categorias, contas fixas, um
empréstimo pessoal, um carnê, 2 metas e orçamento por categoria. O script **faz login como o usuário demo e grava pelo
cliente normal**, sujeito à RLS — não usa `service_role`.

```bash
# 1. crie o usuário demo em Authentication → Users (e inclua o e-mail em ALLOWED_EMAILS)
# 2. rode, lendo SUPABASE_URL/KEY do .env.local:
DEMO_EMAIL=demo@example.com DEMO_PASSWORD='***' npx tsx --env-file=.env.local scripts/seed-demo.ts
# para recriar do zero (APAGA os dados da conta demo):
DEMO_EMAIL=demo@example.com DEMO_PASSWORD='***' npx tsx --env-file=.env.local scripts/seed-demo.ts --reset
```

Sem `--reset`, o script se recusa a rodar se a conta já tiver lançamentos.

## Deploy (Vercel + Supabase)

1. Importe o repositório na Vercel (framework Next.js).
2. Cadastre as variáveis de ambiente (marque `PLUGGY_CLIENT_SECRET` como *sensitive*).
3. No Supabase, em *Authentication → URL Configuration*, use o domínio de produção como *Site URL* e adicione
   `https://<seu-dominio>/auth/confirm` (e `http://localhost:3000/auth/confirm`) às *Redirect URLs*.
4. Checklist completo de configuração segura em [docs/seguranca.md](docs/seguranca.md).

## Screenshots

Capturadas com os dados **fictícios** do `scripts/seed-demo.ts` (nenhum dado real).

| Início (desktop) | Início (celular) |
|---|---|
| ![Início com saldo de hoje, próximo fechamento e plano do mês](docs/screenshots/inicio-desktop.png) | ![Início no celular](docs/screenshots/inicio-mobile.png) |

| Cartões e faturas (celular) | Plano: fluxo de caixa |
|---|---|
| ![Ciclo do cartão, fatura projetada e máximo sugerido até o fechamento](docs/screenshots/cartoes-mobile.png) | ![Plano com quanto pode gastar por período](docs/screenshots/plano-desktop.png) |

| Empréstimos e carnês | Lançamentos |
|---|---|
| ![Cronograma de parcelas e saldo devedor](docs/screenshots/emprestimos-desktop.png) | ![Lançamentos do mês por dia, com origem e categoria](docs/screenshots/lancamentos-desktop.png) |

| Contas fixas | Bancos e saldo |
|---|---|
| ![Contas fixas com status do mês](docs/screenshots/contas-fixas-desktop.png) | ![Contas, cartões, base do plano e Open Finance opcional](docs/screenshots/bancos-desktop.png) |

<details><summary>Mais telas</summary>

![Login](docs/screenshots/login.png)
![Plano no celular](docs/screenshots/plano-mobile.png)
![Cartões no desktop](docs/screenshots/cartoes-desktop.png)

</details>

## Roadmap e documentação

- [Roadmap](docs/roadmap.md) — estado atual e próximas fases (CI, alertas, patrimônio, IRPF, insights com IA)
- [Arquitetura](docs/arquitetura.md) — C4, fluxos, modelo de dados, riscos
- [Segurança](docs/seguranca.md) — modelo de ameaças, mitigações e runbooks
- [ADRs](docs/adr/)

## Licença

MIT — veja [LICENSE](LICENSE).
