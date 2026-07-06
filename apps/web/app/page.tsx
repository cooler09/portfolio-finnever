import { Suspense } from 'react';
import { fetchListings } from '@/lib/api';
import { ListingCard } from '@/components/ListingCard';
import { SearchFilters } from '@/components/SearchFilters';

export const dynamic = 'force-dynamic';

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;

  let results;
  let error: string | null = null;
  try {
    results = await fetchListings(params);
  } catch (e) {
    error = (e as Error).message;
  }

  return (
    <div className="container">
      <section className="hero">
        <h1>Find your place in New York.</h1>
        <p>
          Finnever is a media-and-technology company that sells real estate — browse the city&apos;s
          most distinctive homes.
        </p>
      </section>

      <Suspense fallback={<div className="filters">Loading filters…</div>}>
        <SearchFilters />
      </Suspense>

      {error ? (
        <p className="err">
          Couldn&apos;t reach the API ({error}). Start it with <code>pnpm dev</code> and make sure
          Postgres is seeded (<code>pnpm db:up &amp;&amp; pnpm seed</code>).
        </p>
      ) : (
        <>
          <div className="result-meta">
            <span>{results!.total} homes</span>
          </div>
          <div className="grid">
            {results!.results.map((l) => (
              <ListingCard key={l.id} listing={l} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
