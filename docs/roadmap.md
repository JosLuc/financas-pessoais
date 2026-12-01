# Roadmap — saúde financeira completa

> Documento vivo. Visão de planejador financeiro + product owner para o **perfil-alvo** do app: pessoa assalariada com
> renda em uma ou duas parcelas no mês, vários cartões de crédito com fechamento e vencimento próprios e faturas pagas
> com o salário. Arquitetura: [`arquitetura.md`](arquitetura.md). Segurança: [`seguranca.md`](seguranca.md).

## Pergunta-guia

O app precisa responder, nesta ordem, às perguntas que um planejador financeiro faria:

1. **Consigo pagar tudo até o próximo salário?** (fluxo de caixa por ciclo de cartão)
2. **Estou gastando dentro do plano?** (orçamento por categoria e por ciclo)
3. **Estou protegido?** (reserva de emergência, dívidas e parcelas futuras)
4. **Estou ficando mais rico?** (patrimônio líquido, investimentos, taxa de poupança)
5. **Estou cumprindo minhas obrigações e metas?** (IR, metas com data)

Legenda de esforço: **P** ≤ 1 dia · **M** 2–5 dias · **G** > 1 semana.

## Estado atual

Pronto:

- Lançamentos manuais, NFC-e por QR Code, sync com o Meu Pluggy e importação OFX/CSV, com **deduplicação entre fontes**.
- Renda com dia de pagamento e **reconhecimento automático de salário**; contas fixas com **detecção de recorrentes**.
- **Motor de fluxo de caixa por ciclo de cartão** (`card-cycle.ts`, `cashflow.ts`): faturas fechadas e estimadas,
  linha do tempo até o próximo salário, piso de segurança, gasto livre por dia e orçamento por cartão.
- **Checkpoints de fechamento** (N dias antes de cada fechamento) com revisão do ciclo e ações concretas.
- **Empréstimos e carnês** fora da fatura: vínculo automático do pagamento, saldo devedor estimado, antecipação.
- Orçamento mensal por categoria, metas com aporte sugerido, plano de ação priorizado.
- Exportação completa dos dados (JSON), CSP e cabeçalhos de segurança, cadastro pelo app desativado.
- **22 arquivos de teste / 505 testes** (Vitest) cobrindo domínio, parsers, deduplicação e segurança.

Lacunas transversais: CI, backup agendado, observabilidade, testes E2E e notificações.

## Fase 1 — Fundação operacional

Objetivo: o usuário **confia** nos números do ciclo e é **avisado** na hora certa.

| # | Item | Por que importa | Esforço | Depende de |
|---|---|---|---|---|
| 1.1 | **CI no GitHub Actions** (`npm ci`, `typecheck`, `lint`, `vitest run`, `next build`) em push/PR; branch protection em `main`; Dependabot semanal | Regressão no motor de ciclo ou na deduplicação não pode passar despercebida. É a fitness function mais barata. | P | — |
| 1.2 | **Parcelas a vencer nas próximas faturas** — usar `installmentNumber/totalInstallments` das transações de cartão do Pluggy (e parcelas manuais) para projetar o comprometimento das próximas 6–12 faturas | Parcelamento é a dívida invisível; sem isso a projeção subestima as faturas futuras. | M | — |
| 1.3 | **Alertas via Telegram** (ver decisão abaixo): checkpoint de fechamento, "saldo projetado negativo antes do salário", consentimento Pluggy expirando em 15 dias, sync falhando há 48 h | Sem aviso, o checkpoint não acontece. | M | — |
| 1.4 | **Backup semanal criptografado** (`pg_dump` → `age` → artefato) | Plano gratuito do Supabase não tem backup baixável; também evita a pausa por inatividade. Detalhes em `seguranca.md` §7. | P | 1.1 |
| 1.5 | **MFA TOTP** + política RLS `aal2` e **teste de RLS no CI** (dois usuários, isolamento) | Os itens de maior risco restantes em `seguranca.md`. | M | 1.1 |
| 1.6 | **Sentry (plano gratuito)** só para erros do servidor, sem PII (`beforeSend` removendo descrições/valores) | Falhas do Pluggy e do parser de OFX hoje só aparecem nos logs da Vercel. | P | — |

**Pronto quando:** dois ciclos de cartão seguidos em que a projeção do dia de pagamento erra < R$ 50 e os checkpoints
foram recebidos e feitos; CI verde obrigatório; restauração de backup testada uma vez.

### Decisão: canal de alertas (gratuito)

| Canal | Prós | Contras | Veredito |
|---|---|---|---|
| **Telegram Bot** | Grátis, confiável no Android/iOS, pouco código, entrega com o app fechado | Conteúdo passa pelo Telegram (não E2E em bots) | **Escolhido** — mensagens sem valores exatos ("Fatura do cartão X fecha em 2 dias — revise") e link para o app |
| PWA Web Push | Nativo, sem terceiro de mensagem | Exige service worker, VAPID, assinatura por aparelho; iOS só com PWA instalado | Fase 3 |
| E-mail | Simples, arquivável | Vira ruído, cai no spam | Só para resumo mensal |

**Agendamento:** os alertas precisam rodar **sem o usuário logado**, e o app não usa `service_role` por princípio.
Recomendação: **`pg_cron` + Supabase Edge Function** — a regra de "quem precisa de alerta" vira uma função SQL
`security definer` de leitura mínima, e a Edge Function guarda o token do bot. Registrar em **ADR 0003**.

## Fase 2 — Visão de saúde financeira

| # | Item | Por que importa | Esforço | Depende de |
|---|---|---|---|---|
| 2.1 | **Orçamento por categoria por ciclo de cartão** (do dia seguinte ao fechamento até o próximo fechamento), além do mês civil: "quanto ainda posso gastar em Mercado até o fechamento" | Para quem concentra gastos no crédito, o "mês" é o ciclo do cartão. | M | — |
| 2.2 | **Reserva de emergência**: meta especial = N × custo essencial mensal (6 meses é a referência comum para assalariados); barra de meses cobertos | Primeiro degrau de qualquer plano financeiro; sem ela, imprevisto vira rotativo. | P | categorias essencial/não essencial |
| 2.3 | **Patrimônio líquido e evolução**: snapshots mensais (contas + investimentos − faturas abertas − parcelas futuras), gráfico de 12 meses | Responde "estou ficando mais rico?". | M | 1.2, 2.4 |
| 2.4 | **Investimentos via Pluggy** (`GET /investments`) + lançamento manual de posições | Completa o patrimônio; spike de 1 dia para medir a cobertura por instituição. | M | spike |
| 2.5 | **Relatórios mensal e anual**: renda, gasto por categoria, taxa de poupança, variação vs. mês anterior e média de 3 meses | A revisão mensal de 15 minutos é o hábito que mais move o ponteiro. | M | 2.1 |
| 2.6 | **Testes E2E (Playwright)** nos fluxos críticos: login, lançamento manual, importar OFX, checkpoint de fatura; contra Supabase local no CI | Pega regressões de UI/Server Actions que o Vitest não pega. | M | 1.1 |
| 2.7 | **Detecção de anomalias por regras** (assinatura nova, cobrança duplicada, tarifa bancária, gasto 2× a média da categoria) | Alto valor, custo zero, sem IA. | P | 1.3 |

**Pronto quando:** a revisão mensal é feita só pelo app; reserva e patrimônio aparecem no painel; E2E no CI.

## Fase 3 — Otimização e conveniência

| # | Item | Por que importa | Esforço | Depende de |
|---|---|---|---|---|
| 3.1 | **Ajudante de IRPF**: marcar despesas dedutíveis (saúde, educação com teto, PGBL), guardar CNPJ/CPF do prestador, relatório anual e "Bens e Direitos" com saldos de 31/12 | Economiza horas na declaração e evita malha fina. | M | 2.3, 2.4 |
| 3.2 | **Insights com IA (Claude API)** — resumo **anonimizado** mensal (totais por categoria, taxa de poupança, variações; sem descrições, CNPJs, nomes ou contas), sob botão explícito; fallback para as regras | Conselhos em linguagem natural sobre padrões que regras não capturam. | M | 2.5 |
| 3.3 | **Simulador de independência financeira**: patrimônio, aporte, taxa real, regra dos 4%; PGBL × VGBL | Horizonte de longo prazo para as metas. | P | 2.3 |
| 3.4 | **Modo offline mínimo**: service worker que cacheia o shell e enfileira lançamentos manuais, sem cachear dados financeiros | Útil no caixa sem sinal; complexidade real com RSC + Server Actions. | G | — |
| 3.5 | **Web Push** (complementa ou substitui o Telegram) | Remove um terceiro do caminho dos alertas. | M | 3.4 |
| 3.6 | **Saúde das integrações**: histórico de sincronizações (duração, contagens, erro) e alerta se não houver transações novas em 3 dias | Detecta falha silenciosa do Open Finance. | P | 1.6 |

### Custo estimado da IA (3.2)

Premissa: ~8k tokens de entrada e ~1,5k de saída por chamada, uma chamada por mês (ou por semana). Mesmo com o modelo
mais capaz, o custo fica em centavos de dólar por mês; com a Batch API, metade disso. Recomendação: chave
`ANTHROPIC_API_KEY` **só no servidor**, limite de gasto mensal no Console e um teste unitário que falha se o payload
enviado contiver campos fora da allowlist (fitness function de anonimização).

## Ordem sugerida

```
Fase 1: 1.1 CI → 1.5 MFA/RLS no CI → 1.4 backup → 1.2 parcelas futuras → 1.3 alertas → 1.6 Sentry
Fase 2: 2.1 orçamento por ciclo → 2.2 reserva → 2.4 investimentos → 2.3 patrimônio → 2.5 relatórios → 2.7 anomalias → 2.6 E2E
Fase 3: 3.1 IRPF → 3.2 IA → 3.3 FI → 3.6 saúde das integrações → 3.4/3.5 offline + push
```

## Fora de escopo

Multiusuário/família, app nativo, iniciação de pagamento (Pix via Open Finance), cotação em tempo real de ativos,
recomendação de produto financeiro específico.

## Decisões em aberto

| Decisão | Quando |
|---|---|
| Telegram vs. Web Push para alertas (ADR 0003) | Antes de 1.3 |
| `pg_cron` + Edge Function vs. cron na Vercel com `service_role` (recomendado: `pg_cron`) | Antes de 1.3 |
| Meses de reserva-alvo padrão (3, 6 ou 12) | 2.2 |
| Envio de agregados anonimizados a um provedor de IA (consentimento explícito do usuário) | 3.2 |
