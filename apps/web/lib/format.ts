import type { ListingType } from '@finnever/types';

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

/** Prices are stored in cents. Rentals read "/mo". */
export function formatPrice(cents: number, listingType: ListingType): string {
  const base = usd.format(cents / 100);
  return listingType === 'rental' ? `${base}/mo` : base;
}

export function formatBaths(baths: number): string {
  return Number.isInteger(baths) ? String(baths) : baths.toFixed(1);
}

const STATUS_LABEL: Record<string, string> = {
  active: 'For sale',
  coming_soon: 'Coming soon',
  pending: 'In contract',
  contingent: 'Contingent',
  sold: 'Sold',
  rented: 'Rented',
};

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}
