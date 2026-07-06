'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback } from 'react';

/** Client filter bar. Reads/writes the URL query so results stay SSR + shareable. */
export function SearchFilters() {
  const router = useRouter();
  const params = useSearchParams();

  const onSubmit = useCallback(
    (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const next = new URLSearchParams();
      for (const [k, v] of form.entries()) {
        if (typeof v === 'string' && v.trim() !== '') next.set(k, v);
      }
      router.push(`/?${next.toString()}`);
    },
    [router],
  );

  const get = (k: string) => params.get(k) ?? '';

  return (
    <form className="filters" onSubmit={onSubmit}>
      <label>
        Search
        <input name="q" placeholder="Address…" defaultValue={get('q')} />
      </label>
      <label>
        Type
        <select name="listingType" defaultValue={get('listingType')}>
          <option value="">Any</option>
          <option value="sale">For sale</option>
          <option value="rental">For rent</option>
        </select>
      </label>
      <label>
        Home
        <select name="propertyType" defaultValue={get('propertyType')}>
          <option value="">Any</option>
          <option value="condo">Condo</option>
          <option value="coop">Co-op</option>
          <option value="townhouse">Townhouse</option>
          <option value="multi_family">Multi-family</option>
        </select>
      </label>
      <label>
        Min $
        <input name="minPrice" type="number" placeholder="0" defaultValue={get('minPrice')} />
      </label>
      <label>
        Max $
        <input name="maxPrice" type="number" placeholder="Any" defaultValue={get('maxPrice')} />
      </label>
      <label>
        Beds
        <select name="minBeds" defaultValue={get('minBeds')}>
          <option value="">Any</option>
          <option value="1">1+</option>
          <option value="2">2+</option>
          <option value="3">3+</option>
          <option value="4">4+</option>
        </select>
      </label>
      <label>
        Sort
        <select name="sort" defaultValue={get('sort')}>
          <option value="newest">Newest</option>
          <option value="price_desc">Price: high to low</option>
          <option value="price_asc">Price: low to high</option>
        </select>
      </label>
      <button className="btn" type="submit">
        Search
      </button>
    </form>
  );
}
