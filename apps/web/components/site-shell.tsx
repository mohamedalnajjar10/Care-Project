'use client';

import {
  Banknote,
  Bell,
  Bookmark,
  CalendarClock,
  CalendarDays,
  LogOut,
  MessageSquare,
  ShieldCheck,
  Stethoscope,
  UserRound,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import type { NotificationItem, NotificationsPage } from '../lib/booking';
import { protectedRequest, signOut as endSession } from '../lib/client-api';
import { connectNamespaceSocket } from '../lib/realtime';
import { Brand } from './brand';
import { IncomingCallBanner } from './incoming-call-banner';
import { NotificationToastHost } from './notification-toast-host';

const SEEN_TOAST_STORAGE_KEY = 'cure_seen_toast_ids';
const RECENT_TOAST_WINDOW_MS = 90_000;
const DISCONNECTED_POLL_MS = 4_000;
const CONNECTED_SYNC_MS = 15_000;
const MAX_SEEN_IDS = 60;

function readSeenIds(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.sessionStorage.getItem(SEEN_TOAST_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((entry): entry is string => typeof entry === 'string'),
    );
  } catch {
    return new Set();
  }
}

function writeSeenIds(ids: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    const trimmed = [...ids].slice(-MAX_SEEN_IDS);
    window.sessionStorage.setItem(
      SEEN_TOAST_STORAGE_KEY,
      JSON.stringify(trimmed),
    );
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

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
  const isDoctor = role === 'DOCTOR';
  const isAdmin = role === 'ADMIN';
  const inDoctorWorkspace = path === '/doctor' || path.startsWith('/doctor/');
  const inAdminWorkspace = path === '/admin' || path.startsWith('/admin/');
  const homeHref = isDoctor ? '/doctor' : isAdmin ? '/admin' : '/doctors';
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let activeSocket: Socket | undefined;
    let socketConnecting = false;
    const seenIds = readSeenIds();

    function markSeen(id: string) {
      if (seenIds.has(id)) return;
      seenIds.add(id);
      if (seenIds.size > MAX_SEEN_IDS) {
        const first = seenIds.values().next().value;
        if (first) seenIds.delete(first);
      }
      writeSeenIds(seenIds);
    }

    function emitToastOnce(item: NotificationItem) {
      if (!item || typeof item.id !== 'string' || seenIds.has(item.id)) return;
      markSeen(item.id);
      window.dispatchEvent(
        new CustomEvent<NotificationItem>('cure:notification-received', {
          detail: item,
        }),
      );
      if (
        item.type.startsWith('APPOINTMENT_') &&
        (window.location.pathname === '/doctor' ||
          window.location.pathname === '/admin')
      ) {
        router.refresh();
      }
    }

    async function syncNotifications(options: {
      triggerId?: string;
      initialBoot?: boolean;
    }) {
      try {
        const page = await protectedRequest<Partial<NotificationsPage>>(
          '/api/notifications?page=1&limit=5',
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;

        if (typeof page.meta?.unreadCount === 'number') {
          setUnreadCount(page.meta.unreadCount);
        }

        const items = Array.isArray(page.data) ? page.data : [];
        const nowMs = Date.now();

        if (options.triggerId) {
          const matched = items.find((entry) => entry.id === options.triggerId);
          if (matched && !matched.isRead) {
            emitToastOnce(matched);
          }
        }

        for (const item of items) {
          if (!item || typeof item.id !== 'string') continue;
          const createdMs = Date.parse(item.createdAt);
          const isRecent =
            Number.isFinite(createdMs) &&
            nowMs - createdMs <= RECENT_TOAST_WINDOW_MS;

          if (!item.isRead && !seenIds.has(item.id)) {
            if (isRecent || options.triggerId) {
              emitToastOnce(item);
            } else if (options.initialBoot) {
              // Avoid spamming old unread items from earlier sessions on first load.
              markSeen(item.id);
            }
          }
        }
      } catch {
        // Ignore unauthenticated or transiently aborted requests on shell render.
      }
    }

    async function ensureSocketConnected() {
      if (activeSocket?.connected || socketConnecting || controller.signal.aborted) {
        return;
      }
      socketConnecting = true;
      try {
        const socket = await connectNamespaceSocket(
          '/notifications',
          controller.signal,
        ).catch(() => undefined);
        if (!socket || controller.signal.aborted) {
          socket?.disconnect();
          return;
        }
        activeSocket?.disconnect();
        activeSocket = socket;
        const onConnected = () => {
          socket.emit('subscribe');
          void syncNotifications({ initialBoot: false });
        };
        socket.on('notification', (incoming?: Partial<NotificationItem>) => {
          void handleRealtimeNotification(incoming);
        });
        socket.on('connect', onConnected);
        socket.on('connect_error', () => {
          // Allow fallback poll & focus listeners to rebuild with a fresh ticket.
          if (activeSocket === socket && !socket.connected) {
            socket.disconnect();
            activeSocket = undefined;
          }
        });
        if (socket.connected) {
          onConnected();
        }
      } finally {
        socketConnecting = false;
      }
    }

    async function handleRealtimeNotification(
      incoming?: Partial<NotificationItem>,
    ) {
      if (
        incoming &&
        typeof incoming.id === 'string' &&
        typeof incoming.title === 'string' &&
        typeof incoming.message === 'string' &&
        typeof incoming.type === 'string'
      ) {
        emitToastOnce(incoming as NotificationItem);
        void refreshUnread();
        return;
      }
      await syncNotifications({
        triggerId: typeof incoming?.id === 'string' ? incoming.id : undefined,
        initialBoot: false,
      });
    }

    async function refreshUnread() {
      try {
        const body = await protectedRequest<{ unreadCount?: number }>(
          '/api/notifications/unread-count',
          { signal: controller.signal },
        );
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
    const onFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return;
      void syncNotifications({ initialBoot: false });
      void ensureSocketConnected();
    };

    window.addEventListener('cure:notifications-updated', onUpdated);
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    // Start initial sync and WebSocket connection in parallel.
    void syncNotifications({ initialBoot: true });
    void ensureSocketConnected();

    let lastConnectedSync = Date.now();
    const fallbackPoll = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      if (!activeSocket?.connected) {
        void syncNotifications({ initialBoot: false });
        void ensureSocketConnected();
        return;
      }
      if (Date.now() - lastConnectedSync >= CONNECTED_SYNC_MS) {
        lastConnectedSync = Date.now();
        void syncNotifications({ initialBoot: false });
      }
    }, DISCONNECTED_POLL_MS);

    return () => {
      controller.abort();
      window.clearInterval(fallbackPoll);
      window.removeEventListener('cure:notifications-updated', onUpdated);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      activeSocket?.disconnect();
    };
  }, [role, router]);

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
          <Brand href={homeHref} />
          <nav aria-label="Main navigation">
            {isDoctor ? (
              <>
                <Link
                  href="/doctor"
                  aria-current={path === '/doctor' ? 'page' : undefined}
                >
                  <Stethoscope size={17} aria-hidden="true" />{' '}
                  <span>Doctor workspace</span>
                </Link>
                {!inDoctorWorkspace && (
                  <>
                    <Link
                      href="/doctor/appointments"
                      aria-current={
                        path === '/doctor/appointments' ||
                        path === '/appointments'
                          ? 'page'
                          : undefined
                      }
                    >
                      <CalendarDays size={17} aria-hidden="true" />{' '}
                      <span>Appointments</span>
                    </Link>
                    <Link
                      href="/doctor/schedule"
                      aria-current={
                        path === '/doctor/schedule' ? 'page' : undefined
                      }
                    >
                      <CalendarClock size={17} aria-hidden="true" />{' '}
                      <span>Availability</span>
                    </Link>
                  </>
                )}
                <Link
                  href="/messages"
                  aria-current={path === '/messages' ? 'page' : undefined}
                >
                  <MessageSquare size={17} aria-hidden="true" />{' '}
                  <span>Messages</span>
                </Link>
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
                {!inDoctorWorkspace && (
                  <Link
                    href="/doctor/settlements"
                    aria-current={
                      path === '/doctor/settlements' ? 'page' : undefined
                    }
                  >
                    <Banknote size={17} aria-hidden="true" />{' '}
                    <span>Settlements</span>
                  </Link>
                )}
                <Link
                  href="/profile"
                  aria-current={path === '/profile' ? 'page' : undefined}
                >
                  <UserRound size={17} aria-hidden="true" />{' '}
                  <span>My profile</span>
                </Link>
              </>
            ) : isAdmin ? (
              <>
                <Link
                  href="/admin"
                  aria-current={path === '/admin' ? 'page' : undefined}
                >
                  <ShieldCheck size={17} aria-hidden="true" />{' '}
                  <span>Administration</span>
                </Link>
                {!inAdminWorkspace && (
                  <>
                    <Link
                      href="/admin/appointments"
                      aria-current={
                        path === '/admin/appointments' ? 'page' : undefined
                      }
                    >
                      <CalendarDays size={17} aria-hidden="true" />{' '}
                      <span>Appointments</span>
                    </Link>
                    <Link
                      href="/admin/users"
                      aria-current={
                        path === '/admin/users' ? 'page' : undefined
                      }
                    >
                      <UserRound size={17} aria-hidden="true" />{' '}
                      <span>Users</span>
                    </Link>
                    <Link
                      href="/admin/settlements"
                      aria-current={
                        path === '/admin/settlements' ? 'page' : undefined
                      }
                    >
                      <Banknote size={17} aria-hidden="true" />{' '}
                      <span>Settlements</span>
                    </Link>
                  </>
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
                <Link
                  href="/profile"
                  aria-current={path === '/profile' ? 'page' : undefined}
                >
                  <UserRound size={17} aria-hidden="true" />{' '}
                  <span>My profile</span>
                </Link>
              </>
            ) : (
              <>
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
                {role && (
                  <Link
                    href="/profile"
                    aria-current={path === '/profile' ? 'page' : undefined}
                  >
                    <UserRound size={17} aria-hidden="true" />{' '}
                    <span>My profile</span>
                  </Link>
                )}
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
      <NotificationToastHost role={role} />
      <IncomingCallBanner enabled={Boolean(role) && !isAdmin} />
      {children}
      <footer className="site-footer">
        <div className="shell footer-row">
          <Brand href={homeHref} />
          {isDoctor ? (
            <>
              <p>
                Manage your clinic schedule, patient consultations, and payouts
                on Cure.
              </p>
              <Link href="/doctor">Doctor workspace</Link>
            </>
          ) : isAdmin ? (
            <>
              <p>Monitor clinic operations, users, and settlements on Cure.</p>
              <Link href="/admin">Administration</Link>
            </>
          ) : (
            <>
              <p>Find doctors and explore their profiles on Cure.</p>
              <Link href="/doctors">Find doctors</Link>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
