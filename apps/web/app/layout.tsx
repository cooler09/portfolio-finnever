import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'Finnever — NYC Real Estate',
  description: 'A media-and-technology company that sells real estate.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="site-header">
          <div className="bar">
            <Link href="/" className="brand">
              Finn<span>ever</span>
            </Link>
            <nav>
              <Link href="/?listingType=sale">Buy</Link>
              <Link href="/?listingType=rental">Rent</Link>
              <a href="http://localhost:5173" target="_blank" rel="noreferrer">
                Agent Portal
              </a>
            </nav>
          </div>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
