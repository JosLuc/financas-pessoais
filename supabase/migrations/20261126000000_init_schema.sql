-- Schema inicial
create table public.income_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  amount_cents bigint not null check (amount_cents > 0),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  occurred_on date not null,
  description text not null check (char_length(description) between 1 and 200),
  amount_cents bigint not null check (amount_cents > 0),
  kind text not null default 'expense' check (kind in ('expense','income','transfer')),
  category text not null default 'Outros',
  source text not null default 'manual' check (source in ('manual','nfce','open_finance','import')),
  external_id text,
  merchant_cnpj text,
  created_at timestamptz not null default now(),
  constraint transactions_external_uniq unique (user_id, source, external_id)
);
create index transactions_user_date on public.transactions(user_id, occurred_on desc);

create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  access_key char(44) not null check (access_key ~ '^[0-9]{44}$'),
  issuer_name text,
  issuer_cnpj text,
  issued_on date,
  total_cents bigint,
  url text,
  transaction_id uuid references public.transactions(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, access_key)
);
create index receipts_tx on public.receipts(transaction_id);

create table public.receipt_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  receipt_id uuid not null references public.receipts(id) on delete cascade,
  description text not null,
  quantity numeric(12,4),
  unit text,
  unit_price_cents bigint,
  total_cents bigint
);
create index receipt_items_receipt on public.receipt_items(receipt_id);

alter table public.income_sources enable row level security;
alter table public.transactions enable row level security;
alter table public.receipts enable row level security;
alter table public.receipt_items enable row level security;

do $$
declare t text;
begin
  foreach t in array array['income_sources','transactions','receipts','receipt_items'] loop
    execute format('create policy "own_select" on public.%I for select to authenticated using ((select auth.uid()) = user_id)', t);
    execute format('create policy "own_insert" on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "own_update" on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)', t);
    execute format('create policy "own_delete" on public.%I for delete to authenticated using ((select auth.uid()) = user_id)', t);
  end loop;
end $$;
