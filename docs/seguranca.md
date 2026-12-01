# Segurança — modelo de ameaças, mitigações e runbook

> Documento vivo (revisado em 2026-11-26). Complementa a seção 6 de [`arquitetura.md`](arquitetura.md).
> Escopo: app de uso pessoal (**um usuário por instalação**), dados bancários reais via Meu Pluggy, Next.js 16 na
> Vercel Hobby, Supabase free (`sa-east-1`). Cada pessoa que usa o app hospeda a própria instância.

## 1. Ativos (o que proteger)

| # | Ativo | Onde vive | Por que importa |
|---|---|---|---|
| A1 | **Dados financeiros** (transações, saldos, faturas, itens de NFC-e, nome do titular via `/identity`) | Postgres Supabase | Revelam renda, hábitos, saúde (farmácia), localização. Vazamento = dano pessoal + LGPD. |
| A2 | **`PLUGGY_CLIENT_SECRET`** + IDs dos items (`pluggy_items.item_id`) | Env da Vercel + tabela | Juntos dão **leitura** de todas as contas conectadas, direto na API do Pluggy, sem passar pelo app. |
| A3 | **Sessão Supabase** (access JWT ~1 h + refresh token em cookie) | Navegador do celular/PC | Quem tem o cookie é o usuário até o refresh ser revogado. |
| A4 | **Identidade do usuário**: senha do app, e-mail (recupera senha), contas de Supabase, Vercel, GitHub, Pluggy | Provedores | Comprometer o e-mail ou um painel de admin dá acesso a tudo acima. |
| A5 | **Código e pipeline** (repo, dependências npm, deploys) | GitHub + Vercel | Código malicioso no deploy lê A1/A2 com os privilégios do servidor. |
| A6 | **Backups/exportações** | (a criar) | Uma cópia esquecida e sem criptografia vira o vazamento mais fácil. |

Fato que reduz o impacto: Open Finance via Pluggy é **somente leitura** — não existe iniciação de pagamento. O pior caso é perda de **confidencialidade** (e integridade dos dados do app), não perda de dinheiro.

## 2. Fronteiras de confiança

```mermaid
flowchart LR
  subgraph Device["Celular / PC do usuário (TB1)"]
    B[Navegador / PWA<br/>cookies de sessão]
  end
  subgraph Vercel["Vercel Hobby (TB2)"]
    P[proxy.ts] --> SA[Server Actions / RSC<br/>requireUser + zod]
    SA --> L[src/lib<br/>pluggy, sync, nfce, statement]
    ENV[(Env: PLUGGY_CLIENT_SECRET,<br/>ALLOWED_EMAILS, SITE_URL)]
  end
  subgraph Supabase["Supabase sa-east-1 (TB3)"]
    AU[Auth / GoTrue]
    DB[(Postgres + RLS)]
  end
  subgraph Ext["Terceiros (TB4)"]
    PL[Pluggy API]
    SF[SEFAZ *.gov.br]
  end
  GH[GitHub + npm (TB5)] -->|deploy| Vercel
  B -- HTTPS --> P
  B -. chave publishable + JWT .-> AU
  B -. PostgREST direto (possível) .-> DB
  SA -- JWT do usuário --> DB
  L -- X-API-KEY --> PL
  L -- GET allowlist --> SF
```

Pontos-chave: (1) a API do Supabase é **pública** — qualquer um com a chave publishable fala com Auth e PostgREST; a barreira real é a **RLS**; (2) o segredo do Pluggy só existe na TB2; (3) TB5 (dependências, GitHub, Vercel) tem poder total sobre TB2.

## 3. STRIDE-lite — principais riscos (probabilidade × impacto)

Escala 1–3. Risco = P × I. Ordenado do maior para o menor.

| # | Ameaça (STRIDE) | P | I | R | Mitigação principal |
|---|---|---|---|---|---|
| R1 | **Celular perdido/roubado desbloqueado** com sessão ativa (S, I) | 2 | 3 | **6** | Bloqueio de tela forte; runbook 6.1 (logout global); sessão curta |
| R2 | **Comprometimento do e-mail do usuário** → reset de senha do app e dos painéis (S, E) | 2 | 3 | **6** | 2FA no e-mail; MFA TOTP no app; 2FA em todos os painéis |
| R3 | **Dependência npm maliciosa/comprometida** lê env e exfiltra o segredo do Pluggy (T, I) | 2 | 3 | **6** | Lockfile + `npm ci`, Dependabot, poucas deps, revisão de updates, CI |
| R4 | **Vazamento de segredo** (Pluggy no log, `.env.local` copiado, print de tela, variável em Preview) (I) | 2 | 3 | **6** | Sensitive env vars, segredo só em Production, push protection, rotação |
| R5 | **Perda de dados**: projeto free pausado/apagado, migration errada, sem backup (D) | 2 | 3 | **6** | Backup automático criptografado (seção 7), migrations versionadas |
| R6 | **Brute force / credential stuffing** direto no Auth do Supabase (S) | 2 | 2 | 4 | Senha longa única, MFA, rate limit do Auth, signups desligados |
| R7 | **Bug de RLS** em tabela nova (esquecer `enable row level security`) (I, E) | 1 | 3 | 3 | Fitness function no CI que falha se tabela `public` sem RLS |
| R8 | **Conta Vercel/GitHub/Supabase comprometida** (E) | 1 | 3 | 3 | 2FA/passkey nos três, sem tokens de longa duração soltos |
| R9 | **XSS/clickjacking** — injeção via descrição de transação/NFC-e/OFX renderizada (T, I) | 1 | 3 | 3 | React escapa por padrão; CSP e `frame-ancestors 'none'` aplicados (4.2) |
| R10 | **Preview deployment público** com dados de produção (I) | 2 | 1 | 2 | Deployment Protection; previews sem segredo do Pluggy |
| R11 | **SSRF** pela URL do QR da NFC-e (I, E) | 1 | 2 | 2 | Já mitigado: allowlist `*.<uf>.gov.br`, redirects revalidados, 2 MB, timeout |
| R12 | **Pluggy comprometido / muda termos** (I, D) | 1 | 2 | 2 | Runbook 6.4; plano B OFX/CSV já existe |
| R13 | **Repúdio**: não saber se um acesso foi seu (R) | 2 | 1 | 2 | Logs de Auth do Supabase; tela "sessões/último login" (futuro) |

## 4. Mitigações

### 4.1 Já existentes (verificado no código)

- **Defesa em profundidade de authz:** `proxy.ts` (sem sessão → `/login`) → `requireUser()` (exige `ALLOWED_EMAILS`, *fail closed* em produção) → **RLS** `own_*` com `(select auth.uid()) = user_id` em todas as tabelas, inclusive `pluggy_items`.
- **Sem `service_role`** em lugar nenhum; o sync roda com o JWT do usuário, inclusive no `after()` (`auto-sync.ts`).
- **Segredo do Pluggy server-only** (`server-only` em `pluggy.ts`; sem `NEXT_PUBLIC_`).
- **zod** em todas as Server Actions; limites de tamanho (QR 2000, upload 3 MB).
- **SSRF da SEFAZ** mitigado (allowlist, redirect manual, 2 MB, 10 s).
- **Login sem enumeração** (mensagens genéricas); link de e-mail usa `SITE_URL`, nunca o header Origin.
- **CSRF de Server Actions**: o Next valida Origin × Host nas actions.
- **Logout** (`signOut()`, escopo padrão `global` no supabase-js) revoga os refresh tokens de **todos** os dispositivos.
- `.env*` no `.gitignore` (só `.env.example` com placeholders é versionado); nenhum segredo no repositório. Sem service worker → nada de dados em cache offline no aparelho.
- Minimização: não guarda número de cartão nem CPF da NFC-e.

### 4.2 Implementado depois da auditoria e próximos passos

Já implementado (antes listado como lacuna):

- **Cabeçalhos de segurança** (`src/lib/security-headers.ts`, aplicados via `headers()` do `next.config.ts`): CSP com `default-src 'self'`, `connect-src` derivado de `NEXT_PUBLIC_SUPABASE_URL` no build, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri`/`form-action 'self'`; `X-Frame-Options: DENY`, `Referrer-Policy`, `X-Content-Type-Options: nosniff`, `Permissions-Policy` (câmera só na própria origem, para o leitor de QR). Cobertos por testes.
- **Exportação de dados** (`/exportar`): JSON completo com todas as tabelas do usuário — portabilidade (LGPD) e backup manual (seção 7).
- **Cadastro pelo app removido**: a tela de login só autentica; usuários são criados no painel do Supabase.

Próximos passos (roadmap):

| Prioridade | Ação | Esforço |
|---|---|---|
| Alta | **MFA TOTP** do Supabase Auth (grátis): tela de cadastro do autenticador + desafio no login; política RLS **restritiva** `(select auth.jwt()->>'aal') = 'aal2'` e checagem de AAL no `proxy.ts`. | M |
| Alta | **Fitness function de RLS** no CI: query em `pg_class.relrowsecurity` que falha se houver tabela em `public` sem RLS ou sem as 4 políticas; teste com 2 usuários (Supabase local) garantindo isolamento. | M |
| Média | Botão **"Sair de todos os dispositivos"** explícito e exibição do "último login" (`user.last_sign_in_at`). | P |
| Média | **Higiene de logs**: helper `logSafe()` que nunca registra descrição, valores, `item_id` ou corpo de resposta do Pluggy. | P |
| Baixa | Reautenticação para ações destrutivas (apagar banco/item, exportar tudo). | P |

### 4.3 Checklist para quem hospedar a própria instância

Cada instalação é de um usuário e roda nas contas de quem a hospeda. Recomendações de configuração, na ordem:

**Contas pessoais (base de tudo)**
- E-mail usado no app com 2FA (passkey ou app autenticador, não SMS) e códigos de recuperação guardados offline — é a raiz da cadeia (R2).
- Gerenciador de senhas; senha do app com 16+ caracteres, única.

**Supabase**
- MFA na conta do dashboard (Account → Security).
- Auth → Sign In/Providers: **"Allow new users to sign up" desligado**; confirmação de e-mail ligada.
- Auth → Password: tamanho mínimo 12+. *Leaked password protection* é recurso pago; no plano gratuito, use senha gerada pelo gerenciador.
- Auth → MFA: habilitar TOTP (pré-requisito do item de MFA do roadmap).
- **JWT expiry** em 900 s (15 min): reduz a janela de um access token roubado; o refresh é transparente.
- Auth → URL Configuration: Site URL e Redirect URLs **apenas** com o domínio de produção (+ localhost).
- **Backups**: o plano gratuito não oferece backup baixável nem PITR — configure o backup da seção 7.
- **Pausa por inatividade** (~7 dias no plano gratuito): o job de backup semanal também conta como atividade.
- Rodar o **Security Advisor** do dashboard após aplicar migrations.

**Vercel**
- 2FA/passkey na conta.
- **Deployment Protection** ligado: previews exigem login.
- `PLUGGY_CLIENT_SECRET` como **Sensitive** e só no ambiente **Production** (R10).
- Um único domínio de produção; não divulgar URLs de preview.
- Revisar integrações e tokens com acesso às variáveis de ambiente.

**GitHub**
- 2FA/passkey na conta. Em repositório público, confira que nenhum `.env*` foi versionado.
- **Push protection** (bloqueia push de segredo conhecido) e **Dependabot** (alertas + `dependabot.yml` semanal).
- Branch protection em `main` com CI obrigatório.
- Vercel com acesso **só** ao repositório da instância.

**Pluggy (Meu Pluggy)**
- 2FA na conta, se disponível.
- Rotação do client secret anual e imediata em qualquer suspeita (runbook 6.2).
- IP allowlist não é viável com IPs dinâmicos da Vercel: compense com rotação e monitoramento do "último sync".
- Revisar periodicamente os consentimentos ativos e remover conexões não usadas.

**Dispositivo / PWA**
- Bloqueio de tela com biometria + PIN; localização e apagamento remoto ativos.
- Em computador compartilhado, sempre "Sair".
- Com JWT curto + logout global, a exposição após perda do aparelho depende de revogar a sessão rapidamente — tenha o runbook à mão.

## 5. Sinais de alerta (o que observar)

- E-mail do Supabase de login/troca de senha que você não fez.
- `last_sign_in_at` diferente do seu último uso; Auth logs (Dashboard → Logs → Auth) com IP/país estranho.
- Sync do Pluggy falhando com 401/403 sem você ter mudado nada (segredo rotacionado por outro?).
- Deploy na Vercel que você não disparou; commit desconhecido; alerta do Dependabot crítico.

## 6. Runbook de incidentes

Princípio: **conter → revogar → rotacionar → verificar → registrar** (anote data/hora e o que fez em `docs/incidentes.md`, sem segredos).

### 6.1 Celular perdido ou roubado
1. Pelo PC (ou outro aparelho): entrar no app → **Sair** (logout global revoga todos os refresh tokens). Alternativa: Supabase Dashboard → Authentication → Users → seu usuário → *Sign out user*/revogar sessões.
2. Trocar a senha do app (Dashboard ou fluxo de recuperação) e a senha do **e-mail** se o e-mail estava logado no aparelho.
3. Bloquear/apagar o aparelho remotamente (Google Find My Device / Find My).
4. Se o app de autenticador (TOTP) estava só nesse celular: usar códigos de recuperação; reenrolar MFA.
5. Bancos: o app de finanças não move dinheiro, mas os **apps bancários** no aparelho sim — siga o procedimento de cada banco.
6. O access token já emitido vale até expirar (≤ 15 min se o JWT expiry foi reduzido).

### 6.2 Segredo vazado (Pluggy secret, senha do banco de dados, token Vercel/GitHub)
1. **Rotacionar imediatamente** no provedor (Pluggy dashboard → novas credenciais; Supabase → Database → reset password; revogar token).
2. Atualizar a env na Vercel (Production) → **Redeploy** (env só vale após novo deploy).
3. Se esteve no Git: rotacionar é obrigatório; reescrever histórico é secundário (o segredo já deve ser tratado como público).
4. Verificar uso indevido: logs da Vercel, Auth logs do Supabase, último acesso no painel Pluggy.
5. Para segredo do Pluggy: considerar também **desconectar e reconectar os items** (novos `item_id`) se houver indício de uso.

### 6.3 Login suspeito
1. Logout global (6.1 passo 1) e troca de senha do app **e do e-mail**.
2. Ativar/reenrolar MFA TOTP; conferir se signups continuam desligados e se não surgiu outro usuário em Authentication → Users (apagar se houver).
3. Revisar Auth logs (IP, user agent, horário) e dados alterados recentemente (`created_at` das transações, `bank_accounts`, `pluggy_items`).
4. Restaurar do último backup se houver adulteração (seção 7).

### 6.4 Pluggy comprometido (incidente anunciado pelo Pluggy ou comportamento anômalo)
1. Rotacionar o client secret; remover a env da Vercel se quiser suspender o sync (o app segue **manual-first** e com OFX/CSV).
2. No Meu Pluggy e nos apps dos bancos: **revogar os consentimentos** Open Finance.
3. Avaliar reconectar só depois do comunicado oficial; até lá, usar importação OFX/CSV.

## 7. Backup e exportação

### Opções

| Critério | A. `pg_dump` agendado (GitHub Actions → artefato criptografado) | B. Exportação CSV/JSON no app |
|---|---|---|
| Automático | **Sim** (cron semanal) | Não — depende de lembrar |
| Restauração completa (schema + dados + vínculos) | **Sim** (`pg_restore`/`psql`) | Parcial (JSON reimportável exige código) |
| Novo segredo de alto valor | Sim: string de conexão no GitHub Secrets (lê tudo, ignora RLS) | **Não** (usa a sessão + RLS) |
| Mantém o projeto free ativo | Sim (atividade semanal) | Não |
| Custo | R$ 0 (minutos do Actions; artefatos contam na cota de 500 MB de repo privado) | R$ 0 |
| Portabilidade LGPD / uso em planilha | Ruim | **Ótima** |

### Recomendação: **A como backup**, B como recurso de produto (já disponível)

Backup que depende de disciplina não é backup. Implementar A com estes controles:

1. **Role dedicada só leitura** (`backup_reader`, `LOGIN`, senha longa): `GRANT USAGE ON SCHEMA public` + `SELECT ON ALL TABLES` + `ALTER DEFAULT PRIVILEGES ... GRANT SELECT`; e política RLS `for select to backup_reader using (true)` em cada tabela (ou `BYPASSRLS`, se o Supabase permitir na sua versão). **Nunca** usar a senha do `postgres`.
2. Conexão pelo **pooler Supavisor em modo session** (a conexão direta do free é IPv6; runners do GitHub são IPv4).
3. Job semanal: instalar `postgresql-client` na mesma major do servidor → `pg_dump --schema=public --format=custom` → **criptografar com `age`** para uma chave pública do usuário (a privada fica só no gerenciador de senhas/offline) → `actions/upload-artifact` com `retention-days: 90`. Nunca subir o dump sem criptografia, nem imprimir nada nos logs.
4. Secrets no GitHub: `BACKUP_DATABASE_URL` e `AGE_RECIPIENT` (pública). Habilitar a action apenas em `main`, `permissions: contents: read`, actions fixadas por SHA.
5. **Teste de restauração trimestral** em Postgres local (`docker run postgres`): backup sem restore testado não conta.
6. `auth.users` fica fora (o usuário recria a conta); o `user_id` dos dados é preservado — documentar o passo de remapear se o UUID mudar.

B já existe (`/exportar`, JSON completo): cobre o direito do titular e serve de cópia extra antes de migrations arriscadas. A (backup agendado) é item do roadmap.
