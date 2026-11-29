import Link from 'next/link';
import { Brand } from '../components/brand';

export default function NotFound() {
  return (
    <main id="main" className="shell missing">
      <Brand />
      <div className="state-panel">
        <h1>Page not found</h1>
        <p>The page you’re looking for may have moved.</p>
        <Link className="button primary" href="/doctors">
          Find doctors
        </Link>
      </div>
    </main>
  );
}
