import type { ListingDetail, SearchResults } from '@finnever/types';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8787';

/** Server-side fetch of the listings list (SSR — SEO-critical). */
export async function fetchListings(
  params: Record<string, string | string[] | undefined>,
): Promise<SearchResults> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) v.forEach((x) => qs.append(k, x));
    else qs.set(k, v);
  }
  const res = await fetch(`${API}/listings?${qs.toString()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`listings fetch failed: ${res.status}`);
  return (await res.json()) as SearchResults;
}

export async function fetchListing(id: string): Promise<ListingDetail | null> {
  const res = await fetch(`${API}/listings/${id}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`listing fetch failed: ${res.status}`);
  return (await res.json()) as ListingDetail;
}

export const API_URL = API;
