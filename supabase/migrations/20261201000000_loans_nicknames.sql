-- Empréstimos parcelados (separados das faturas), apelido de contas/cartões e base de saldo do plano.

create table if not exists public.loans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  institution text check (institution is null or char_length(institution) <= 80),
  source text not null default 'manual' check (source in ('manual','open_finance')),
  external_id text check (external_id is null or char_length(external_id) <= 120),
  contract_amount_cents bigint check (contract_amount_cents is null or contract_amount_cents > 0),
  outstanding_cents bigint check (outstanding_cents is null or outstanding_cents >= 0),
  installment_cents bigint not null check (installment_cents > 0),
  installments_total smallint not null check (installments_total between 1 and 600),
  installments_paid smallint not null default 0 check (installments_paid >= 0),
  first_due_date date not null,
  due_day smallint not null check (due_day between 1 and 31),
  monthly_rate numeric(8,6) check (monthly_rate is null or (monthly_rate >= 0 and monthly_rate < 1)),
  -- texto que aparece no extrato quando a parcela é debitada (ex.: "EMPRESTIMO", "PARC CRED")
  match_hint text check (match_hint is null or char_length(match_hint) <= 60),
  -- conta de onde a parcela sai (bank_accounts.id); null = conta principal
  pay_account_id uuid,
  active boolean not null default true,
  user_locked boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint loans_paid_le_total check (installments_paid <= installments_total),
  unique (user_id, source, external_id)
);
create index if not exists loans_user on public.loans (user_id) where active;

-- Pagamentos de parcelas vinculados a lançamentos (evita contar a parcela duas vezes).
create table if not exists public.loan_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  loan_id uuid not null references public.loans(id) on delete cascade,
  installment_number smallint not null check (installment_number >= 1),
  transaction_id uuid,
  paid_on date,
  created_at timestamptz not null default now(),
  unique (loan_id, installment_number),
  foreign key (transaction_id, user_id) references public.transactions (id, user_id) on delete set null (transaction_id)
);
create unique index if not exists loan_payments_tx_uniq on public.loan_payments (transaction_id) where transaction_id is not null;
create index if not exists loan_payments_user on public.loan_payments (user_id);
create index if not exists loan_payments_tx_user on public.loan_payments (transaction_id, user_id);

alter table public.loans enable row level security;
alter table public.loan_payments enable row level security;
do $$
declare t text;
begin
  foreach t in array array['loans','loan_payments'] loop
    execute format('drop policy if exists "own_select" on public.%I', t);
    execute format('drop policy if exists "own_insert" on public.%I', t);
    execute format('drop policy if exists "own_update" on public.%I', t);
    execute format('drop policy if exists "own_delete" on public.%I', t);
    execute format('create policy "own_select" on public.%I for select to authenticated using ((select auth.uid()) = user_id)', t);
    execute format('create policy "own_insert" on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "own_update" on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "own_delete" on public.%I for delete to authenticated using ((select auth.uid()) = user_id)', t);
  end loop;
end $$;
revoke all on public.loans, public.loan_payments from anon;

-- Apelido editável de contas e cartões (a sincronização nunca sobrescreve).
alter table public.bank_accounts
  add column if not exists nickname text check (nickname is null or char_length(nickname) between 1 and 60);

-- Base de saldo do plano: só a conta principal (padrão) ou a soma das contas marcadas.
alter table public.user_settings
  add column if not exists balance_basis text not null default 'primary' check (balance_basis in ('primary','included'));
