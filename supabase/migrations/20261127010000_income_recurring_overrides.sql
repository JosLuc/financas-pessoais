-- Saldo editável (override), renda com dia de pagamento/vigência e lançamentos recorrentes/parcelados.
-- Aplicar DEPOIS de 20261127000000_accounts_items_recategorize.sql. Tudo aditivo.

/* ---------------------------- bank_accounts: override de saldo ---------------------------- */
-- Vale no lugar do saldo sincronizado até uma sincronização trazer dado mais novo que override_at
-- (o app limpa as duas colunas nesse momento).
alter table public.bank_accounts
  add column if not exists balance_override_cents bigint,
  add column if not exists override_at timestamptz;

alter table public.bank_accounts
  add constraint bank_accounts_override_pair check ((balance_override_cents is null) = (override_at is null));

/* ---------------------------- income_sources ---------------------------- */
alter table public.income_sources
  add column if not exists pay_day smallint check (pay_day is null or pay_day between 1 and 31),
  add column if not exists kind text not null default 'salario' check (kind in ('salario','extra','beneficio','outro')),
  add column if not exists start_month date check (start_month is null or extract(day from start_month) = 1),
  add column if not exists end_month date check (end_month is null or extract(day from end_month) = 1);

alter table public.income_sources
  add constraint income_sources_month_range check (start_month is null or end_month is null or start_month <= end_month);

/* ---------------------------- recurring_expenses ---------------------------- */
alter table public.recurring_expenses
  add column if not exists auto_create boolean not null default true,
  add column if not exists start_month date not null default (date_trunc('month', now()))::date
    check (extract(day from start_month) = 1),
  add column if not exists end_month date check (end_month is null or extract(day from end_month) = 1),
  add column if not exists installments_total smallint check (installments_total is null or installments_total between 1 and 360),
  add column if not exists on_card boolean not null default false;

alter table public.recurring_expenses
  add constraint recurring_expenses_month_range check (end_month is null or start_month <= end_month);

-- Contas fixas cadastradas antes desta migração eram só para planejamento/casamento:
-- não passam a gerar lançamentos sozinhas, e a vigência começa no mês em que foram criadas.
update public.recurring_expenses
   set auto_create = false,
       start_month = (date_trunc('month', created_at at time zone 'America/Sao_Paulo'))::date;

/* ---------------------------- transactions.source += 'recurring' ---------------------------- */
alter table public.transactions drop constraint if exists transactions_source_check;
alter table public.transactions
  add constraint transactions_source_check check (source in ('manual','nfce','open_finance','import','recurring'));
