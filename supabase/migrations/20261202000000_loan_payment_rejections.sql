-- Empréstimos: revisão.
--  1) loans: unique (id, user_id) para FKs compostas (filho só aponta para empréstimo do MESMO usuário).
--  2) loan_payments.loan_id: FK simples → composta (loan_id, user_id) → loans (id, user_id).
--  3) loan_payment_rejections: vínculos (empréstimo, lançamento) que o usuário desfez. O vínculo automático
--     com o extrato nunca recria esses pares.
--  4) loans.outstanding_paid_count: quantas parcelas estavam pagas quando o saldo devedor foi informado
--     (pelo usuário ou pelo banco). Se a contagem mudar, o app volta a estimar o saldo.
--
-- Idempotente. Antes de aplicar, confira que não há pagamento de outro usuário (deve voltar 0 linhas):
--   select p.id from public.loan_payments p join public.loans l on l.id = p.loan_id where l.user_id <> p.user_id;

/* ------------------------------ loans (id, user_id) ------------------------------ */
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'loans_id_user_uniq' and conrelid = 'public.loans'::regclass) then
    alter table public.loans add constraint loans_id_user_uniq unique (id, user_id);
  end if;
end $$;

/* ------------------------ loan_payments → FK composta ------------------------ */
do $$
declare r record;
begin
  for r in
    select c.conname
    from pg_constraint c
    where c.contype = 'f'
      and c.conrelid = 'public.loan_payments'::regclass
      and c.confrelid = 'public.loans'::regclass
      and c.conname <> 'loan_payments_loan_user_fkey'
  loop
    execute format('alter table public.loan_payments drop constraint %I', r.conname);
  end loop;
end $$;
alter table public.loan_payments drop constraint if exists loan_payments_loan_user_fkey;
alter table public.loan_payments
  add constraint loan_payments_loan_user_fkey
  foreign key (loan_id, user_id) references public.loans (id, user_id) on delete cascade;
create index if not exists loan_payments_loan_user on public.loan_payments (loan_id, user_id);

/* ------------------------------ rejeições ------------------------------ */
create table if not exists public.loan_payment_rejections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  loan_id uuid not null,
  transaction_id uuid not null,
  created_at timestamptz not null default now(),
  constraint loan_payment_rejections_uniq unique (loan_id, transaction_id),
  constraint loan_payment_rejections_tx_user_fkey
    foreign key (transaction_id, user_id) references public.transactions (id, user_id) on delete cascade,
  constraint loan_payment_rejections_loan_user_fkey
    foreign key (loan_id, user_id) references public.loans (id, user_id) on delete cascade
);
create index if not exists loan_payment_rejections_user on public.loan_payment_rejections (user_id);
create index if not exists loan_payment_rejections_tx_user on public.loan_payment_rejections (transaction_id, user_id);
create index if not exists loan_payment_rejections_loan_user on public.loan_payment_rejections (loan_id, user_id);

alter table public.loan_payment_rejections enable row level security;
drop policy if exists "own_select" on public.loan_payment_rejections;
drop policy if exists "own_insert" on public.loan_payment_rejections;
drop policy if exists "own_update" on public.loan_payment_rejections;
drop policy if exists "own_delete" on public.loan_payment_rejections;
create policy "own_select" on public.loan_payment_rejections for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "own_insert" on public.loan_payment_rejections for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "own_update" on public.loan_payment_rejections for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own_delete" on public.loan_payment_rejections for delete to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.loan_payment_rejections from anon;

/* ------------------------- saldo devedor informado ------------------------- */
alter table public.loans
  add column if not exists outstanding_paid_count smallint
    check (outstanding_paid_count is null or outstanding_paid_count between 0 and 600);
-- Linhas antigas: o melhor palpite é a contagem de pagas de hoje (sequência + avulsas registradas),
-- a mesma que o app calcula; assim o saldo já gravado continua valendo até a próxima parcela.
update public.loans l
  set outstanding_paid_count = least(
    l.installments_total,
    l.installments_paid + (
      select count(*) from public.loan_payments p
      where p.loan_id = l.id and p.installment_number > l.installments_paid
        and p.installment_number <= l.installments_total
    )
  )
  where l.outstanding_cents is not null and l.outstanding_paid_count is null;
