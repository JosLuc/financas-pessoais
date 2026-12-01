# ADR 0002 — Deduplicação entre NFC-e, Open Finance e lançamentos manuais

- **Status:** aceito
- **Data:** 2026-11-26
- **Decisores:** mantenedor do projeto

## Contexto e problema

A mesma compra pode chegar ao app por **até três caminhos**:

1. **NFC-e** — o usuário escaneia o QR do cupom no caixa (tem itens, CNPJ, data de emissão e total);
2. **Open Finance** (Meu Pluggy) — a transação do cartão/conta aparece dias depois, com descrição curta do adquirente;
3. **Manual** — o usuário digitou antes de lembrar de escanear.

Além disso, o mesmo cupom pode ser escaneado duas vezes e a mesma sincronização Pluggy pode rodar várias vezes. Sem deduplicação, o painel do mês **conta a despesa em dobro**, o que destrói a confiança nos indicadores (`src/lib/insights.ts`).

Não existe um identificador comum entre a NFC-e e a transação bancária: o extrato não traz a chave de acesso, e a data do cartão pode ser a data de processamento, não a da compra.

## Fatores de decisão

- Nunca duplicar despesas (integridade do painel).
- Nunca perder a riqueza da NFC-e (itens) quando a compra já veio do banco.
- Idempotência: repetir uma importação não deve ter efeito.
- Preferir erro "falso negativo visível" (usuário corrige) a "falso positivo silencioso" (compra legítima sumindo).

## Opções consideradas

1. **Só chave natural** (chave de acesso / id do Pluggy) — idempotente, mas não cruza fontes.
2. **Chave natural + casamento heurístico entre fontes** (valor ±1 centavo, data ±3 dias, fontes diferentes) e **vincular** a nota à transação existente.
3. **Fila de conciliação manual** — toda possível duplicata vai para revisão do usuário.
4. **Fuzzy matching por descrição/estabelecimento** (similaridade de texto + CNPJ).

## Decisão

**Opção 2**, em duas camadas:

### Camada 1 — idempotência por chave natural (garantida pelo banco)

| Fonte | Chave | Constraint |
|---|---|---|
| NFC-e | chave de acesso de 44 dígitos (validada por DV módulo 11 em `src/lib/nfce.ts`) | `receipts UNIQUE (user_id, access_key)` |
| NFC-e → transação | `transactions.external_id = chave`, `source = 'nfce'` | constraint `transactions_external_uniq unique (user_id, source, external_id)` (**completa, não parcial**) |
| Open Finance | id da transação no Pluggy em `external_id`, `source = 'open_finance'` | mesma constraint; `upsert(..., { onConflict: 'user_id,source,external_id', ignoreDuplicates: true }).select('id')` |
| Nota → transação vinculada | `receipts.transaction_id` | índice único parcial `receipts_transaction_uniq (transaction_id) where transaction_id is not null` (migration `20261126120000`) |

`transactions_external_uniq` é uma constraint UNIQUE comum (já aplicada no banco). Como `NULL`s são distintos numa unique, lançamentos manuais sem `external_id` não colidem, e o `ON CONFLICT (user_id, source, external_id)` gerado pelo PostgREST casa com a constraint sem precisar de predicado (o que falhava com `42P10` no índice parcial original).

A aplicação também verifica antes (`receipts` por `access_key`) para dar uma mensagem amigável, mas a garantia final é a violação `23505`, tratada como "já adicionada". No sync, a contagem de "novas transações" vem das linhas realmente inseridas (`.select('id')` após o `ON CONFLICT DO NOTHING`), não do tamanho do lote enviado.

### Camada 2 — casamento entre fontes (`findLikelyDuplicate` em `src/lib/dedupe.ts`)

Critério: `kind = 'expense'`, **fonte diferente**, `|valor − alvo| ≤ 1 centavo`, `|data − alvo| ≤ 3 dias`; escolhe o mais próximo na data. A busca no banco usa a janela `dateWindow(data, 3)` e a faixa de valor ±1 (`findCandidates` em `src/app/(app)/actions.ts`).

Ação por fluxo:

| Entrada | Encontrou candidata | Ação |
|---|---|---|
| NFC-e (`importNfce`) | sim | **Não insere transação**; cria `receipts` + `receipt_items` com `transaction_id` apontando para a transação existente → status `linked` |
| NFC-e | não | Insere transação `source='nfce'` + recibo + itens → `created` |
| Open Finance (`syncOpenFinance`) | sim (nota/manual) | **Pula** a transação do banco (`skippedDup`) |
| Manual (`addTransaction`) | sim | **Avisa** e pede confirmação (`force=1`) — o usuário decide |

#### Regras de cardinalidade (1-para-1)

- **Open Finance → nota/manual é 1-para-1** (`planOpenFinanceImport` em `src/lib/open-finance.ts`). Dentro de um sync, cada lançamento existente de nota/manual casa com **no máximo uma** transação do Pluggy: depois de usado, sai da lista de candidatos. Assim, duas compras reais de mesmo valor no extrato não são "absorvidas" pela mesma nota — a segunda é importada. Ids do Pluggy já importados (`source='open_finance'`) são pulados antes do casamento e **não consomem** candidatos; ids repetidos no mesmo lote também são ignorados.
- **Uma nota por transação.** Em `importNfce`, transações que já têm `receipts.transaction_id` apontando para elas são **excluídas** das candidatas; uma segunda nota de mesmo valor/data cria a própria transação em vez de se vincular à mesma. O índice `receipts_transaction_uniq` garante isso no banco em caso de corrida.
- Candidatas do sync: só `kind='expense'` e `source in ('nfce','manual')`, a partir de `from − 3 dias` (a janela do casamento), paginadas com `.range()` (limite de 1000 linhas do PostgREST). Os ids Open Finance já existentes vêm de uma consulta separada e leve (`select external_id`).
- Transações do Pluggy com `status = 'PENDING'` não são importadas; valor = `amountInAccountCurrency ?? amount`; data = dia civil no fuso do app (`APP_TIMEZONE`, padrão `America/Sao_Paulo`) do instante UTC `date`.

## Consequências

**Positivas**
- Repetir scan ou sync é seguro (idempotente no banco).
- A nota "enriquece" a transação bancária com itens em vez de duplicá-la.
- Regra pura, determinística e coberta por testes unitários (`src/lib/lib.test.ts`, `src/lib/review-fixes.test.ts`).

**Negativas / riscos aceitos**
- **Falso positivo:** duas compras legítimas de mesmo valor em ≤3 dias (ex.: o mesmo café de R$ 6,50 todo dia) podem ser fundidas. Mitigação atual: só cruza **fontes diferentes**; manual apenas avisa. Melhoria planejada: considerar CNPJ/nome do estabelecimento quando disponível e mostrar "vinculado a …" com opção de desfazer.
- **Falso negativo:** compras parceladas, gorjeta, cashback ou câmbio mudam o valor → a duplicata passa. O usuário pode excluir manualmente.
- Transação Pluggy pulada por casamento **não guarda o id do Pluggy**: se a transação da nota for excluída depois, a do banco reaparece no próximo sync (comportamento aceitável, até desejável). Alternativa futura: guardar `external_id` do Pluggy como vínculo na transação existente.
- A importação da NFC-e faz 3 escritas não atômicas (transação → recibo → itens) com compensação manual (apaga a transação se o recibo falhar). Recomendado mover para uma função Postgres (`rpc`) transacional.
- O casamento 1-para-1 vale **dentro de um sync**: como a transação Pluggy pulada não é gravada, não há vínculo persistido entre ela e a nota. Em syncs seguintes o mesmo casamento é recalculado (determinístico para a mesma entrada).
- **Resolvido:** o índice `transactions_external_uniq` era parcial (`WHERE external_id IS NOT NULL`), o que fazia o `ON CONFLICT` do PostgREST falhar com `42P10`. Foi substituído pela constraint UNIQUE completa `transactions_external_uniq unique (user_id, source, external_id)`, já aplicada no banco e refletida em `20261126000000_init_schema.sql`.

## Links

- [ADR 0001 — Stack](0001-stack-nextjs-vercel-supabase.md)
- [Arquitetura — fluxo de importação](../arquitetura.md#fluxo-importação-de-nfc-e-por-qr-code-com-deduplicação)
