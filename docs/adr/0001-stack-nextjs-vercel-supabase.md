# ADR 0001 — Stack: Next.js (App Router) na Vercel + Supabase

- **Status:** aceito
- **Data:** 2026-11-26
- **Decisores:** mantenedor do projeto (com apoio do agente arquiteto)

## Contexto e problema

App de finanças pessoais para **um único usuário por instalação** (Brasil), usado principalmente **no celular**, que precisa:

- registrar rendas e lançamentos manuais e mostrar um painel do mês com indicadores e dicas;
- importar compras lendo o **QR Code da NFC-e** (cupom fiscal) — a câmera do celular lê o QR e o servidor busca a página pública da SEFAZ;
- importar transações do banco/cartão via **Open Finance** (Meu Pluggy, gratuito para dados próprios);
- guardar **dados financeiros sensíveis** com isolamento forte e conformidade com a LGPD;
- custar **R$ 0/mês** e ser mantido por uma pessoa nas horas vagas.

Restrições: o mantenedor domina **Spring Boot + Angular**, mas o objetivo é entregar rápido com o mínimo de infraestrutura para operar.

## Fatores de decisão

1. Custo zero (free tier) e nada para operar (sem servidor, sem patch de SO).
2. Segurança dos dados: autenticação gerenciada + autorização no banco.
3. Experiência no celular: abrir câmera, ler QR, "instalar" na tela inicial.
4. Time-to-market para um MVP utilizável.
5. Capacidade de evoluir (Open Finance, IA, metas) sem reescrita.
6. Aderência às habilidades do mantenedor.

## Opções consideradas

1. **Next.js 16 (App Router + Server Actions) na Vercel Hobby + Supabase (Postgres + Auth + RLS)** — PWA.
2. **Next.js na Vercel + Neon (Postgres serverless) + Auth separado** (Neon Auth/Better Auth/Auth.js).
3. **Spring Boot (API) + Angular (SPA)** em container (Render/Fly.io/Railway/Oracle Free) + Postgres gerenciado.
4. **App nativo** (Expo/React Native ou Flutter) + backend (Supabase).
5. **Planilha** (Google Sheets / Excel) com importação manual.

## Decisão

**Opção 1**: Next.js 16 na Vercel (Hobby) + Supabase (região `sa-east-1`, free tier), entregue como **PWA**.

- Toda a lógica de servidor roda em **Server Actions** (`src/app/(app)/actions.ts`) e rotas (`src/app/auth/confirm/route.ts`); não há API pública própria.
- O app usa **apenas a chave publishable (anon)** do Supabase, sempre com a sessão do usuário; a autorização final é feita por **RLS** (`auth.uid() = user_id`) em todas as tabelas. A `service_role` **nunca** é usada.
- Acesso restrito por `ALLOWED_EMAILS` (checado no login e em `requireUser()`) + RLS + cadastro desabilitado no Supabase Auth após criar o usuário.
- Regras de domínio isoladas em módulos puros e testáveis (`src/lib/*`: `nfce`, `dedupe`, `insights`, `categorize`, `money`, `pluggy`), testados com Vitest.

## Trade-offs

| Critério | 1. Next.js + Vercel + Supabase | 2. Next.js + Vercel + Neon | 3. Spring Boot + Angular | 4. App nativo | 5. Planilha |
|---|---|---|---|---|---|
| Custo mensal | R$ 0 (Hobby + free tier) | R$ 0 (free tier Neon) | R$ 0–50 (container sempre ligado ou com cold start longo) | R$ 0 + US$ 25 conta Google Play / US$ 99/ano Apple | R$ 0 |
| Infra para operar | Nenhuma | Nenhuma (mas Auth à parte) | Container, JVM, deploy de 2 artefatos, CORS | Build/stores/updates | Nenhuma |
| Auth + autorização | Prontas (Supabase Auth + RLS) | Neon Auth/Auth.js + RLS ou checagem na app; mais peças | Spring Security a configurar | Depende do backend | Conta Google |
| Isolamento de dados | RLS no banco (defesa em profundidade) | RLS possível, menos integrado | Só na aplicação (ou RLS manual) | Depende do backend | Compartilhamento do arquivo |
| Leitura de QR NFC-e | Câmera via navegador (`@zxing/browser`) | Igual | Igual (Angular) | Melhor (câmera nativa) | Não tem |
| Buscar SEFAZ / Pluggy | Server Action (sem CORS) | Igual | Backend Java | Precisa de backend | Não tem |
| Time-to-market | Alto | Médio-alto | Médio-baixo | Baixo | Altíssimo (mas teto baixo) |
| Aderência às skills | Média (TS/React) | Média | **Alta** | Baixa | Alta |
| Lock-in | Médio (Auth/RLS do Supabase; dados são Postgres puro) | Baixo-médio | Baixo | Médio | Baixo |
| Cold start / latência | Baixa (funções serverless; BD em São Paulo) | Neon suspende o compute ocioso (~0,5–1 s no 1º acesso) | Free tiers dormem (30–60 s de cold start da JVM) | Boa | — |
| Limite free tier relevante | Projeto pausado após 7 dias sem uso; 500 MB BD | 0,5 GB, compute com autosuspend | Horas/memória limitadas | — | — |
| Evolução (IA, Open Finance, metas) | Fácil | Fácil | Fácil | Fácil (com backend) | Difícil |

### Notas sobre as alternativas

- **Neon** é ótimo (branching por PR, serverless driver, scale-to-zero), mas o app precisaria montar Auth e e-mails de confirmação à parte. O Supabase entrega Auth + RLS + painel no mesmo lugar, o que diminui as peças a manter. Como os dados são Postgres puro, **migrar para Neon é uma porta de mão dupla** (pg_dump/restore + trocar Auth).
- **Spring Boot + Angular** aproveitaria as habilidades principais, mas dobra os artefatos (API + SPA), exige hospedar uma JVM (free tiers dormem e o cold start é longo, ruim no celular) e reimplementar auth/autorização. Faz sentido se o app virar produto multiusuário com regras complexas — não é o caso hoje.
- **PWA vs. nativo:** o PWA cobre o que importa (câmera para QR, ícone na tela inicial via `src/app/manifest.ts`, HTTPS). Nativo só se justificaria por notificações push confiáveis no iOS, leitura de SMS/notificações bancárias ou uso offline pesado. Reavaliar na Fase 4 (alertas).
- **Planilha** resolve o controle básico, mas não lê NFC-e, não deduplica, não sincroniza Open Finance e não gera dicas. Continua como **saída** útil (exportar CSV) — não como sistema principal.

## Consequências

**Positivas**
- Zero infraestrutura para operar e custo R$ 0; deploy a cada `git push`.
- Segurança em camadas: proxy (`src/proxy.ts`) → `requireUser()` + `ALLOWED_EMAILS` → RLS no Postgres.
- Server Actions eliminam a necessidade de uma API REST e de CORS; chamadas a SEFAZ e Pluggy ficam no servidor.
- Banco em `sa-east-1` (São Paulo): menor latência para usuários no Brasil e dados no país (ajuda na narrativa LGPD).

**Negativas / riscos aceitos**
- **Vercel Hobby é para uso não comercial** — ok para uso pessoal; se virar produto, migrar para Pro (US$ 20/mês) ou outro host.
- **Supabase free pausa o projeto após ~7 dias sem atividade** — mitigar com uso regular ou um ping agendado (ex.: GitHub Actions semanal).
- Funções da Vercel Hobby têm timeout curto: sincronização de Open Finance com muitas páginas pode estourar — mantida janela de 90 dias e limite de páginas (cursor de `GET /v2/transactions`, 500 por página, máx. 50 páginas por conta) em `src/lib/pluggy-api.ts`.
- Next.js 16 tem APIs novas (ex.: `proxy.ts` no lugar de `middleware.ts`); a curva é maior para quem vem de Spring/Angular.
- O schema do banco hoje está só no projeto Supabase (não versionado no repositório) — ver recomendação de migrations em `docs/arquitetura.md`.

## Links

- [Arquitetura](../arquitetura.md)
- [ADR 0002 — Deduplicação NFC-e × Open Finance](0002-deduplicacao-nfce-open-finance.md)
