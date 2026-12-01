-- Ciclo dos cartões: fechamento, vencimento e o dia em que o usuário pretende pagar a fatura
-- (ex.: fecha 24, vence 1, paga dia 31 quando cai o salário). Aditiva.
alter table public.bank_accounts
  add column if not exists closing_day smallint check (closing_day is null or closing_day between 1 and 31),
  add column if not exists due_day smallint check (due_day is null or due_day between 1 and 31),
  add column if not exists planned_pay_day smallint check (planned_pay_day is null or planned_pay_day between 1 and 31),
  -- datas vindas do Open Finance (creditData.balanceCloseDate / balanceDueDate), quando o banco informa
  add column if not exists next_close_date date,
  add column if not exists next_due_date date,
  -- true quando o usuário editou fechamento/vencimento/pagamento à mão (sync não sobrescreve)
  add column if not exists cycle_locked boolean not null default false;
