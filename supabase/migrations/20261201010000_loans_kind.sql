-- Tipo do parcelamento: empréstimo pessoal (banco), carnê/crediário de loja (ex.: financeira de varejo)
-- ou financiamento. Todos ficam fora da fatura do cartão.
alter table public.loans
  add column if not exists kind text not null default 'emprestimo'
    check (kind in ('emprestimo','carne','financiamento'));
