import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { fetchListing } from '@/lib/api';
import { formatBaths, formatPrice, statusLabel } from '@/lib/format';
import { LeadForm } from '@/components/LeadForm';
import { ViewTracker } from '@/components/ViewTracker';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const listing = await fetchListing(id).catch(() => null);
  if (!listing) return { title: 'Listing — Finnever' };
  return {
    title: `${listing.property.address} — Finnever`,
    description: listing.description,
  };
}

export default async function ListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const listing = await fetchListing(id).catch(() => null);
  if (!listing) notFound();

  const p = listing.property;
  const photos = listing.media.length
    ? listing.media
    : [{ id: 'ph', url: 'https://picsum.photos/seed/ph/1024/768', caption: null }];

  return (
    <div className="container detail">
      <ViewTracker listingId={listing.id} />
      <p className="note" style={{ marginTop: 20 }}>
        <Link href="/">← All homes</Link>
      </p>

      <div className="detail-gallery">
        {photos.slice(0, 5).map((m) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={m.id} src={m.url} alt={m.caption ?? p.address} />
        ))}
      </div>

      <div className="detail-layout">
        <div>
          <span className="badge">{statusLabel(listing.status)}</span>
          <div className="price-lg">{formatPrice(listing.listPrice, listing.listingType)}</div>
          <h1>
            {p.address}
            {p.unit ? `, ${p.unit}` : ''}
          </h1>
          <p className="note">
            {p.neighborhood ? `${p.neighborhood}, ` : ''}
            {p.city}, {p.state} {p.postalCode}
          </p>

          <div className="facts">
            <div>
              <b>{p.beds}</b>
              <span>Beds</span>
            </div>
            <div>
              <b>{formatBaths(p.baths)}</b>
              <span>Baths</span>
            </div>
            {p.sqft ? (
              <div>
                <b>{p.sqft.toLocaleString()}</b>
                <span>Sq Ft</span>
              </div>
            ) : null}
            <div>
              <b>{listing.daysOnMarket}</b>
              <span>Days on market</span>
            </div>
          </div>

          <p style={{ fontSize: '1.05rem', maxWidth: '62ch' }}>{listing.description}</p>
          <p className="note">
            {p.propertyType.replace('_', ' ')} · Listed{' '}
            {new Date(listing.listedAt).toLocaleDateString()}
            {p.yearBuilt ? ` · Built ${p.yearBuilt}` : ''}
          </p>
        </div>

        <aside className="lead-card">
          <div className="agent-row">
            {listing.agent.headshotUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={listing.agent.headshotUrl} alt={listing.agent.fullName} />
            ) : null}
            <div>
              <h3>{listing.agent.fullName}</h3>
              <span className="note">Finnever Brokerage</span>
            </div>
          </div>
          <LeadForm listingId={listing.id} />
        </aside>
      </div>
    </div>
  );
}
