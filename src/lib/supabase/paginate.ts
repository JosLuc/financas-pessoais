/** Busca todas as linhas paginando com .range() (o PostgREST corta em `max-rows`, 1000 por padrão). */
export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  pageSize = 1000,
  maxPages = 50,
): Promise<T[]> {
  const out: T[] = [];
  let start = 0;
  for (let i = 0; i < maxPages; i++) {
    const { data, error } = await page(start, start + pageSize - 1);
    if (error) throw new Error("Falha ao consultar o banco");
    if (!data?.length) return out;
    out.push(...data);
    start += data.length; // avança pelo que veio (funciona mesmo se max-rows < pageSize)
  }
  throw new Error("Linhas demais para ler de uma vez");
}
