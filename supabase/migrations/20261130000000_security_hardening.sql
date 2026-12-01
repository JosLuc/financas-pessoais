-- Endurecimento de segurança (auditoria): defesa em profundidade além da RLS.
--
-- 1) FKs compostas (id, user_id): uma linha filha só pode apontar para um pai do MESMO usuário.
--    A RLS já impede ler/gravar linhas de outro usuário, mas sem isso um INSERT com o id de uma
--    transação alheia (adivinhado/vazado) passaria na FK simples. Agora o banco recusa.
-- 2) Índices cobrindo FKs apontados pelo performance advisor.
-- 3) O papel anon não acessa tabela nenhuma (o app só usa o papel authenticated; o login é feito
--    pelo GoTrue, que não precisa de grants em public).
--
-- Idempotente: pode ser reaplicada. Tabelas pequenas (app pessoal): sem CONCURRENTLY (migrations rodam
-- em transação).
--
-- Antes de aplicar, confira que não há filhos de outro usuário (as 3 consultas devem voltar 0 linhas):
--   select r.id from public.receipts r join public.transactions t on t.id = r.transaction_id where t.user_id <> r.user_id;
--   select i.id from public.receipt_items i join public.receipts r on r.id = i.receipt_id where r.user_id <> i.user_id;
--   select p.id from public.recurring_payments p join public.transactions t on t.id = p.transaction_id where t.user_id <> p.user_id;
-- Requer Postgres 15+ (ON DELETE SET NULL (coluna)).

/* ----------------------------- chaves (id, user_id) ----------------------------- */
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'transactions_id_user_uniq' and conrelid = 'public.transactions'::regclass) then
    alter table public.transactions add constraint transactions_id_user_uniq unique (id, user_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'receipts_id_user_uniq' and conrelid = 'public.receipts'::regclass) then
    alter table public.receipts add constraint receipts_id_user_uniq unique (id, user_id);
  end if;
end $$;

/* ------------------- remove as FKs simples antigas (qualquer nome) ------------------- */
-- Os nomes padrão seriam receipts_transaction_id_fkey, receipt_items_receipt_id_fkey e
-- recurring_payments_transaction_id_fkey; procuramos pelo catálogo para não depender disso.
do $$
declare r record;
begin
  for r in
    select c.conrelid::regclass as tbl, c.conname
    from pg_constraint c
    where c.contype = 'f'
      and (
        (c.conrelid = 'public.receipts'::regclass and c.confrelid = 'public.transactions'::regclass)
        or (c.conrelid = 'public.receipt_items'::regclass and c.confrelid = 'public.receipts'::regclass)
        or (c.conrelid = 'public.recurring_payments'::regclass and c.confrelid = 'public.transactions'::regclass)
      )
      and c.conname not in ('receipts_transaction_user_fkey', 'receipt_items_receipt_user_fkey', 'recurring_payments_transaction_user_fkey')
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;

/* ------------------------------ FKs compostas novas ------------------------------ */
alter table public.receipts drop constraint if exists receipts_transaction_user_fkey;
alter table public.receipts
  add constraint receipts_transaction_user_fkey
  foreign key (transaction_id, user_id) references public.transactions (id, user_id)
  on delete set null (transaction_id);

alter table public.receipt_items drop constraint if exists receipt_items_receipt_user_fkey;
alter table public.receipt_items
  add constraint receipt_items_receipt_user_fkey
  foreign key (receipt_id, user_id) references public.receipts (id, user_id)
  on delete cascade;

alter table public.recurring_payments drop constraint if exists recurring_payments_transaction_user_fkey;
alter table public.recurring_payments
  add constraint recurring_payments_transaction_user_fkey
  foreign key (transaction_id, user_id) references public.transactions (id, user_id)
  on delete set null (transaction_id);

/* ------------------------------ índices de cobertura ------------------------------ */
-- FKs compostas novas (substituem os índices só na 1ª coluna).
create index if not exists receipts_tx_user on public.receipts (transaction_id, user_id);
drop index if exists public.receipts_tx;
create index if not exists receipt_items_receipt_user on public.receipt_items (receipt_id, user_id);
drop index if exists public.receipt_items_receipt;
create index if not exists recurring_payments_tx_user on public.recurring_payments (transaction_id, user_id);
-- Apontados pelo performance advisor (FKs para auth.users e recurring_expenses sem índice).
create index if not exists income_sources_user on public.income_sources (user_id);
create index if not exists receipt_items_user on public.receipt_items (user_id);
create index if not exists recurring_payments_recurring_user on public.recurring_payments (recurring_id, user_id);

/* ---------------------------------- papel anon ---------------------------------- */
-- O app nunca lê/grava dados como anon (toda página/ação exige sessão). Sem grant, mesmo uma política
-- RLS escrita errado no futuro não expõe nada a quem só tem a chave publishable.
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;
