import Link from 'next/link';
import type { ListingDetail } from '@finnever/types';
import { formatBaths, formatPrice, statusLabel } from '@/lib/format';

export function ListingCard({ listing }: { listing: ListingDetail }) {
  const photo = listing.media[0]?.url ?? 'https://picsum.photos/seed/placeholder/1024/768';
  const p = listing.property;
  return (
    <Link href={`/listings/${listing.id}`} className="card">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="photo" src={photo} alt={p.address} loading="lazy" />
      <div className="body">
        <span className="badge">{statusLabel(listing.status)}</span>
        <div className="price">{formatPrice(listing.listPrice, listing.listingType)}</div>
        <div className="addr">
          {p.address}
          {p.unit ? `, ${p.unit}` : ''}
        </div>
        <div className="hood">
          {p.neighborhood ?? p.city}, {p.city}
        </div>
        <div className="stats">
          <span>{p.beds} bd</span>
          <span>{formatBaths(p.baths)} ba</span>
          {p.sqft ? <span>{p.sqft.toLocaleString()} sf</span> : null}
        </div>
      </div>
    </Link>
  );
}
