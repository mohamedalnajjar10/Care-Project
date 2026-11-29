import { HeartPulse } from 'lucide-react';
import Link from 'next/link';

export function Brand() {
  return (
    <Link href="/" className="brand" aria-label="Cure home">
      <HeartPulse size={28} strokeWidth={1.8} aria-hidden="true" />
      <span>Cure</span>
    </Link>
  );
}
