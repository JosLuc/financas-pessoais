-- Contas (principal / no saldo / manuais), items Pluggy por usuário, nomes do titular
-- (transferências entre contas próprias), trava de categoria editada e versão das regras.
-- Tudo aditivo (expand): o código antigo continua funcionando com estas colunas.

/* ---------------------------- user_settings ---------------------------- */
alter table public.user_settings
  add column if not exists own_names text[] not null default '{}',
  add column if not exists rules_version integer not null default 0,
  -- Desliga o Open Finance (sincronização automática e manual); os dados já importados ficam.
  add column if not exists open_finance_enabled boolean not null default true;

alter table public.user_settings
  add constraint user_settings_own_names_max check (cardinality(own_names) <= 10);

/* ---------------------------- transactions ---------------------------- */
-- category_locked: o usuário mudou a categoria à mão → a recategorização automática não mexe.
-- direction: sentido original no banco (credit = entrou, debit = saiu). Necessário para reclassificar
--   income/expense/transfer depois; transfers antigos ficam null e são inferidos pela descrição.
-- account_external_id: conta Pluggy de origem (detecta pagamento de fatura no cartão).
alter table public.transactions
  add column if not exists category_locked boolean not null default false,
  add column if not exists direction text check (direction is null or direction in ('credit','debit')),
  add column if not exists account_external_id text check (account_external_id is null or char_length(account_external_id) <= 100);

update public.transactions
   set direction = case kind when 'income' then 'credit' when 'expense' then 'debit' end
 where source in ('open_finance','import') and direction is null and kind in ('income','expense');

/* ---------------------------- bank_accounts ---------------------------- */
alter table public.bank_accounts
  add column if not exists is_primary boolean not null default false,
  add column if not exists include_in_balance boolean not null default true,
  add column if not exists source text not null default 'open_finance' check (source in ('open_finance','manual')),
  add column if not exists institution text check (institution is null or char_length(institution) <= 80);

alter table public.bank_accounts
  add constraint bank_accounts_name_len check (char_length(name) between 1 and 80);

-- No máximo uma conta principal por usuário.
create unique index if not exists bank_accounts_one_primary
  on public.bank_accounts (user_id) where is_primary;

/* ---------------------------- pluggy_items ---------------------------- */
create table if not exists public.pluggy_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  item_id text not null check (item_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  label text check (label is null or char_length(label) <= 80),
  -- Saúde do item (GET /items/{id}, gravada a cada sincronização). O Meu Pluggy atualiza os dados
  -- a cada ~24 h; o app não consegue forçar atualização.
  institution text check (institution is null or char_length(institution) <= 80),
  status text check (status is null or char_length(status) <= 40),
  execution_status text check (execution_status is null or char_length(execution_status) <= 40),
  last_updated_at timestamptz,
  consent_expires_at timestamptz,
  last_error text check (last_error is null or char_length(last_error) <= 300),
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, item_id)
);

alter table public.pluggy_items enable row level security;

create policy "own_select" on public.pluggy_items for select to authenticated using ((select auth.uid()) = user_id);
create policy "own_insert" on public.pluggy_items for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own_update" on public.pluggy_items for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own_delete" on public.pluggy_items for delete to authenticated using ((select auth.uid()) = user_id);
