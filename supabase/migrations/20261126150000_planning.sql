-- Planejamento: contas fixas fora do cartão, metas, limites por categoria,
-- saldos das contas (Open Finance) e estado da sincronização.

create table public.recurring_expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  amount_cents bigint not null check (amount_cents > 0),
  category text not null default 'Outros',
  due_day smallint not null check (due_day between 1 and 31),
  -- texto para reconhecer o pagamento no extrato (ex.: "VIVO", "CLARO"); opcional
  match_hint text check (match_hint is null or char_length(match_hint) <= 60),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, user_id)
);
create index recurring_expenses_user on public.recurring_expenses(user_id) where active;

-- Marca uma conta fixa como paga em um mês (manual ou casada com uma transação).
create table public.recurring_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  recurring_id uuid not null,
  month date not null check (extract(day from month) = 1),
  transaction_id uuid references public.transactions(id) on delete set null,
  paid_at timestamptz not null default now(),
  unique (recurring_id, month),
  foreign key (recurring_id, user_id) references public.recurring_expenses(id, user_id) on delete cascade
);
create index recurring_payments_user_month on public.recurring_payments(user_id, month);
create unique index recurring_payments_tx_uniq on public.recurring_payments(transaction_id) where transaction_id is not null;

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  target_cents bigint not null check (target_cents > 0),
  saved_cents bigint not null default 0 check (saved_cents >= 0),
  target_date date not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index goals_user on public.goals(user_id) where active;

create table public.category_budgets (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  category text not null check (char_length(category) between 1 and 40),
  limit_cents bigint not null check (limit_cents >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, category)
);

create table public.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  external_id text not null,
  name text not null,
  type text not null check (type in ('BANK','CREDIT','OTHER')),
  balance_cents bigint not null default 0,
  credit_limit_cents bigint,
  updated_at timestamptz not null default now(),
  unique (user_id, external_id)
);

create table public.user_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  last_sync_at timestamptz,
  last_sync_status text,
  updated_at timestamptz not null default now()
);

alter table public.recurring_expenses enable row level security;
alter table public.recurring_payments enable row level security;
alter table public.goals enable row level security;
alter table public.category_budgets enable row level security;
alter table public.bank_accounts enable row level security;
alter table public.user_settings enable row level security;

do $$
declare t text;
begin
  foreach t in array array['recurring_expenses','recurring_payments','goals','category_budgets','bank_accounts','user_settings'] loop
    execute format('create policy "own_select" on public.%I for select to authenticated using ((select auth.uid()) = user_id)', t);
    execute format('create policy "own_insert" on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "own_update" on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "own_delete" on public.%I for delete to authenticated using ((select auth.uid()) = user_id)', t);
  end loop;
end $$;
