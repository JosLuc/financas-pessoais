-- Desmarcar o pagamento de uma conta fixa precisa "grudar": sem isso, a próxima sincronização/abertura do
-- app (materialize + casamento) marcava de novo na hora.
-- Desmarcar agora mantém a linha de recurring_payments do mês com transaction_id = null e dismissed = true:
--   * o casamento automático e a geração do lançamento recorrente PULAM meses com qualquer linha;
--   * a UI só considera "paga" a linha com dismissed = false;
--   * marcar como paga de novo volta dismissed para false.
-- Aplicar DEPOIS de 20261127010000_income_recurring_overrides.sql. Aditiva e segura para rodar com o app no ar
-- (ADD COLUMN com default constante não reescreve a tabela no Postgres 11+). RLS da tabela continua valendo.

alter table public.recurring_payments
  add column if not exists dismissed boolean not null default false;

-- Dispensada nunca aponta para um lançamento.
alter table public.recurring_payments
  drop constraint if exists recurring_payments_dismissed_unlinked;
alter table public.recurring_payments
  add constraint recurring_payments_dismissed_unlinked check (not dismissed or transaction_id is null);
