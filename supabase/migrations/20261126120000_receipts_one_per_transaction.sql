-- Uma nota fiscal por transação (ADR 0002): defesa no banco contra a corrida em que duas NFC-e
-- diferentes são vinculadas à mesma transação existente ao mesmo tempo. A aplicação já exclui
-- transações com nota vinculada do casamento (importNfce); este índice é a garantia final.
--
-- Antes de aplicar, confira que não há violações (deve voltar 0 linhas):
--   select transaction_id, count(*) from public.receipts
--   where transaction_id is not null group by 1 having count(*) > 1;
--
-- Tabela pequena (app pessoal): índice comum, sem CONCURRENTLY (migrations rodam em transação).
create unique index if not exists receipts_transaction_uniq
  on public.receipts (transaction_id)
  where transaction_id is not null;
