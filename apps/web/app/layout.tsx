import type { Metadata } from 'next';
import { connection } from 'next/server';
import './styles.css';

export const metadata: Metadata = {
  title: { default: 'Cure', template: '%s | Cure' },
  description: 'Find doctors and explore their profiles on Cure.',
  robots: { index: false, follow: false },
};

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  await connection();
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
