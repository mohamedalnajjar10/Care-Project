'use client';

import {
  Banknote,
  Bell,
  Bookmark,
  CalendarClock,
  CalendarDays,
  LogOut,
  MessageSquare,
  Stethoscope,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { signOut as endSession } from '../lib/client-api';
import { connectNamespaceSocket } from '../lib/realtime';
import { Brand } from './brand';

export function SiteShell({
  children,
  showAppointments,
  role,
}: {
  children: ReactNode;
  showAppointments: boolean;
  role?: string;
}) {
  const router = useRouter();
  const path = usePathname();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let activeSocket: { disconnect: () => void } | undefined;

    async function loadUnread() {
      try {
        const res = await fetch('/api/notifications/unread-count', {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!res.ok) return;
        const body = (await res.json()) as { unreadCount?: number };
        if (!controller.signal.aborted && typeof body.unreadCount === 'number') {
          setUnreadCount(body.unreadCount);
        }

        if (!activeSocket && !controller.signal.aborted) {
          activeSocket = await connectNamespaceSocket(
            '/notifications',
            controller.signal,
          ).catch(() => undefined);
          if (activeSocket && 'on' in activeSocket) {
            const socket = activeSocket as {
              on: (event: string, fn: () => void) => void;
              disconnect: () => void;
            };
            socket.on('notification', () => {
              void refreshUnread();
            });
          }
        }
      } catch {
        // Ignore unauthenticated or transiently aborted requests on shell render.
      }
    }

    async function refreshUnread() {
      try {
        const res = await fetch('/api/notifications/unread-count', {
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!res.ok) return;
        const body = (await res.json()) as { unreadCount?: number };
        if (!controller.signal.aborted && typeof body.unreadCount === 'number') {
          setUnreadCount(body.unreadCount);
        }
      } catch {
        // Ignore transient badge refresh failures.
      }
    }

    const onUpdated = () => {
      void refreshUnread();
    };
    window.addEventListener('cure:notifications-updated', onUpdated);
    void loadUnread();

    return () => {
      controller.abort();
      window.removeEventListener('cure:notifications-updated', onUpdated);
      activeSocket?.disconnect();
    };
  }, []);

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
            {showAppointments && (
              <Link
                href="/messages"
                aria-current={path === '/messages' ? 'page' : undefined}
              >
                <MessageSquare size={17} aria-hidden="true" />{' '}
                <span>Messages</span>
              </Link>
            )}
            <Link
              href="/notifications"
              aria-current={path === '/notifications' ? 'page' : undefined}
            >
              <Bell size={17} aria-hidden="true" />{' '}
              <span>Notifications</span>
              {unreadCount > 0 && (
                <span
                  className="nav-badge"
                  aria-label={`${unreadCount} unread notifications`}
                >
                  {unreadCount}
                </span>
              )}
            </Link>
            {role === 'DOCTOR' && (
              <>
                <Link
                  href="/doctor/schedule"
                  aria-current={path === '/doctor/schedule' ? 'page' : undefined}
                >
                  <CalendarClock size={17} aria-hidden="true" />{' '}
                  <span>Schedule</span>
                </Link>
                <Link
                  href="/doctor/settlements"
                  aria-current={
                    path === '/doctor/settlements' ? 'page' : undefined
                  }
                >
                  <Banknote size={17} aria-hidden="true" />{' '}
                  <span>Settlements</span>
                </Link>
              </>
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
