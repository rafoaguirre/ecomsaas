import Link from 'next/link';

export function CatalogUnavailable({ slug, id }: { slug: string; id?: string }) {
  const store = `/stores/${encodeURIComponent(slug)}`;
  return (
    <section className="mx-auto max-w-2xl space-y-4 px-4 py-12" role="alert">
      <h1 className="text-2xl font-bold">
        {id ? 'We couldn’t verify this listing' : 'We couldn’t load this store'}
      </h1>
      <p>Try again to check the seller and current availability.</p>
      <div className="flex flex-wrap gap-4">
        <a className="underline" href={id ? `${store}/products/${encodeURIComponent(id)}` : store}>
          Try again
        </a>
        <Link href="/" className="underline">
          Back to the marketplace
        </Link>
      </div>
    </section>
  );
}
