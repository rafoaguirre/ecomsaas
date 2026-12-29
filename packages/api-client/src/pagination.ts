export const CATALOG_PAGE_SIZE = 20;
export const ORDER_PAGE_SIZE = 100;

type Page = { offset: number; pageSize: number };

export function pageWindow(raw: string | string[] | undefined, pageSize: number): Page {
  const value = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : 0;
  const valid = Number.isSafeInteger(value + pageSize) && value % pageSize === 0;
  return { offset: valid ? value : 0, pageSize };
}

interface PageQuery<T> {
  order(column: string, options?: { ascending: boolean }): PageQuery<T>;
  range(
    from: number,
    to: number
  ): PromiseLike<{ data: T[] | null; error: { code: string } | null }>;
}

// The caller supplies an already scoped query. PostgREST ranges are inclusive,
// so requesting one extra row detects a next page without counting the table.
export async function newestPage<T>(
  query: PageQuery<T>,
  { offset, pageSize }: Page,
  errorMessage: string
) {
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .order('id')
    .range(offset, offset + pageSize);

  if (error && !(offset > 0 && error.code === 'PGRST103')) throw new Error(errorMessage);
  const rows = data ?? [];
  return { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}
