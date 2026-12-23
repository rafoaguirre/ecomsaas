import Link from 'next/link';

export default function NotFound() {
  return (
    <section className="mx-auto max-w-2xl space-y-4 px-4 py-12">
      <h1 className="text-2xl font-bold">Page not found</h1>
      <p>This link may be outdated or the page may no longer be available.</p>
      <Link href="/" className="inline-block font-medium underline">
        Back to the marketplace
      </Link>
    </section>
  );
}
