'use client';

import { Bookmark, CalendarDays, LogOut, Stethoscope } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { signOut as endSession } from '../lib/client-api';
import { Brand } from './brand';

export function SiteShell({
  children,
  showAppointments,
}: {
  children: ReactNode;
  showAppointments: boolean;
}) {
  const router = useRouter();
  const path = usePathname();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function signOut() {
    setBusy(true);
    setMessage('');
    try {
      await endSession();
      router.replace('/sign-in');
      router.refresh();
    } catch {
      setMessage('We could not confirm sign-out. Try again.');
      setBusy(false);
    }
  }

  return (
    <div className="site">
      <header className="site-header">
        <div className="shell header-row">
          <Brand />
          <nav aria-label="Main navigation">
            <Link
              href="/doctors"
              aria-current={path === '/doctors' ? 'page' : undefined}
            >
              <Stethoscope size={17} aria-hidden="true" />{' '}
              <span>Find doctors</span>
            </Link>
            <Link
              href="/favorites"
              aria-current={path === '/favorites' ? 'page' : undefined}
            >
              <Bookmark size={17} aria-hidden="true" />{' '}
              <span>Saved doctors</span>
            </Link>
            {showAppointments && (
              <Link
                href="/appointments"
                aria-current={path === '/appointments' ? 'page' : undefined}
              >
                <CalendarDays size={17} aria-hidden="true" />{' '}
                <span>My appointments</span>
              </Link>
            )}
          </nav>
          <button
            onClick={signOut}
            type="button"
            className="button quiet logout"
            disabled={busy}
            aria-label="Sign out"
          >
            <LogOut size={17} aria-hidden="true" />
            <span>{busy ? 'Signing out…' : 'Sign out'}</span>
          </button>
        </div>
      </header>
      {message && (
        <p className="shell field-error shell-message" role="alert">
          {message}
        </p>
      )}
      {children}
      <footer className="site-footer">
        <div className="shell footer-row">
          <Brand />
          <p>Find doctors and explore their profiles on Cure.</p>
          <Link href="/doctors">Find doctors</Link>
        </div>
      </footer>
    </div>
  );
}
