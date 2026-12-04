'use client';

import {
  Bell,
  CalendarCheck2,
  CheckCheck,
  ChevronRight,
  CreditCard,
  MessageSquare,
  Star,
  Video,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { NotificationItem, NotificationsPage } from '../lib/booking';
import { errorMessage, protectedRequest } from '../lib/client-api';
import {
  formatRelativeNotificationTime,
  notificationDescription,
  notificationHref,
  notificationTitle,
  notificationTone,
  type NotificationTone,
} from '../lib/notifications';

type NotificationFilter = 'all' | 'unread';

function CategoryIcon({ tone }: { tone: NotificationTone }) {
  switch (tone) {
    case 'message':
      return <MessageSquare size={18} aria-hidden="true" />;
    case 'call':
      return <Video size={18} aria-hidden="true" />;
    case 'appointment':
      return <CalendarCheck2 size={18} aria-hidden="true" />;
    case 'payment':
      return <CreditCard size={18} aria-hidden="true" />;
    case 'review':
      return <Star size={18} aria-hidden="true" />;
    default:
      return <Bell size={18} aria-hidden="true" />;
  }
}

export function NotificationCenter({
  page,
  role,
}: {
  page: number;
  role?: string;
}) {
  const router = useRouter();
  const [data, setData] = useState<NotificationsPage>();
  const [filter, setFilter] = useState<NotificationFilter>('all');
  const [error, setError] = useState('');
  const [mutating, setMutating] = useState(false);
  const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());
  const [attempt, setAttempt] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const controller = new AbortController();

    protectedRequest<NotificationsPage>(
      `/api/notifications?page=${page}&limit=20`,
      { signal: controller.signal },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        setNowMs(Date.now());
        window.dispatchEvent(new CustomEvent('cure:notifications-updated'));
      })
      .catch((problem: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(problem));
      });

    const onIncoming = () => {
      setAttempt((v) => v + 1);
    };
    window.addEventListener('cure:notification-received', onIncoming);
    const tick = window.setInterval(() => setNowMs(Date.now()), 30_000);

    return () => {
      controller.abort();
      window.removeEventListener('cure:notification-received', onIncoming);
      window.clearInterval(tick);
    };
  }, [page, attempt]);

  function reload() {
    setError('');
    setAttempt((v) => v + 1);
  }

  async function handleCardClick(item: NotificationItem) {
    if (pendingIds.has(item.id)) return;
    setError('');

    if (!item.isRead) {
      const readAtIso = new Date().toISOString();
      setPendingIds((prev) => new Set(prev).add(item.id));
      // Optimistically show Read state immediately on click.
      setData((current) => {
        if (!current) return current;
        return {
          ...current,
          data: current.data.map((entry) =>
            entry.id === item.id
              ? { ...entry, isRead: true, readAt: readAtIso }
              : entry,
          ),
          meta: {
            ...current.meta,
            unreadCount: Math.max(0, current.meta.unreadCount - 1),
          },
        };
      });

      try {
        await protectedRequest(`/api/notifications/${item.id}/read`, {
          method: 'PATCH',
        });
        window.dispatchEvent(new CustomEvent('cure:notifications-updated'));
      } catch (problem) {
        // Revert optimistic update if request failed.
        setData((current) => {
          if (!current) return current;
          return {
            ...current,
            data: current.data.map((entry) =>
              entry.id === item.id
                ? { ...entry, isRead: false, readAt: null }
                : entry,
            ),
            meta: {
              ...current.meta,
              unreadCount: current.meta.unreadCount + 1,
            },
          };
        });
        setError(errorMessage(problem));
      } finally {
        setPendingIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
      }
      return;
    }

    const href = notificationHref(item, role);
    if (href) {
      router.push(href);
    }
  }

  async function markAllRead() {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      await protectedRequest('/api/notifications/read-all', {
        method: 'PATCH',
      });
      const readAtIso = new Date().toISOString();
      setData((current) =>
        current
          ? {
              ...current,
              data: current.data.map((entry) => ({
                ...entry,
                isRead: true,
                readAt: entry.readAt ?? readAtIso,
              })),
              meta: { ...current.meta, unreadCount: 0 },
            }
          : current,
      );
      window.dispatchEvent(new CustomEvent('cure:notifications-updated'));
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  const visibleItems = data
    ? filter === 'unread'
      ? data.data.filter((entry) => !entry.isRead)
      : data.data
    : [];
  const unreadCount = data?.meta.unreadCount ?? 0;

  return (
    <main id="main" className="shell directory notifications-shell">
      <div className="notifications-header">
        <div>
          <h1>Notifications</h1>
          <p className="muted-note">
            Click any unread notification to mark it as read, or click a read
            item to jump straight to its details.
          </p>
        </div>

        {data && (
          <div className="notifications-controls">
            <div
              className="notifications-filter-group"
              role="group"
              aria-label="Filter notifications"
            >
              <button
                type="button"
                className="notifications-filter-pill"
                data-active={filter === 'all' ? 'true' : 'false'}
                onClick={() => setFilter('all')}
              >
                All
              </button>
              <button
                type="button"
                className="notifications-filter-pill"
                data-active={filter === 'unread' ? 'true' : 'false'}
                onClick={() => setFilter('unread')}
              >
                Unread{unreadCount > 0 ? ` (${unreadCount})` : ''}
              </button>
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                className="notifications-mark-all"
                disabled={mutating}
                onClick={() => void markAllRead()}
              >
                {mutating ? 'Marking…' : 'Mark all as read'}
              </button>
            )}
          </div>
        )}
      </div>

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      {!data ? (
        error ? (
          <button type="button" className="button secondary" onClick={reload}>
            Try again
          </button>
        ) : (
          <p role="status">Loading notifications…</p>
        )
      ) : !visibleItems.length ? (
        <div className="state-panel">
          <h2>
            {filter === 'unread'
              ? 'You’re all caught up'
              : 'No notifications yet'}
          </h2>
          <p>
            {filter === 'unread'
              ? 'All notifications on this page have been read.'
              : 'Booking, payment, message, and call alerts appear here.'}
          </p>
          {filter === 'unread' && (
            <button
              type="button"
              className="button secondary"
              onClick={() => setFilter('all')}
            >
              Show all notifications
            </button>
          )}
        </div>
      ) : (
        <div className="notifications-feed-wrap">
          <ul className="notifications-feed" aria-label="Notifications list">
            {visibleItems.map((item) => {
              const tone = notificationTone(item.type);
              const title = notificationTitle(item);
              const description = notificationDescription(item);
              const destination = notificationHref(item, role);
              const relative = formatRelativeNotificationTime(
                item.createdAt,
                nowMs,
              );
              const isPending = pendingIds.has(item.id);
              const cardActionLabel = !item.isRead
                ? `${title} — unread. Click to mark as read.`
                : destination
                  ? `${title} — read. Click to open.`
                  : `${title} — read.`;

              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="notification-card"
                    data-unread={!item.isRead ? 'true' : 'false'}
                    data-navigable={
                      item.isRead && destination ? 'true' : 'false'
                    }
                    disabled={isPending}
                    aria-label={cardActionLabel}
                    onClick={() => void handleCardClick(item)}
                  >
                    <span
                      className="notification-unread-dot"
                      data-visible={!item.isRead ? 'true' : 'false'}
                      aria-hidden="true"
                    />
                    <span
                      className="notification-icon"
                      data-tone={tone}
                      data-read={item.isRead ? 'true' : 'false'}
                    >
                      <CategoryIcon tone={tone} />
                    </span>
                    <span className="notification-card-copy">
                      <strong dir="auto">{title}</strong>
                      {description && (
                        <span className="notification-card-body" dir="auto">
                          {description}
                        </span>
                      )}
                    </span>
                    <span className="notification-card-meta">
                      <time dateTime={item.createdAt}>{relative}</time>
                      {item.isRead ? (
                        <span className="notification-read-state">
                          <CheckCheck size={14} aria-hidden="true" /> Read
                        </span>
                      ) : (
                        <ChevronRight
                          size={16}
                          className="notification-chevron"
                          aria-hidden="true"
                        />
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {(page > 1 || page < data.meta.totalPages) && (
            <nav className="booking-actions" aria-label="Notification pages">
              {page > 1 && (
                <Link
                  href={`/notifications?page=${page - 1}`}
                  className="button secondary"
                >
                  Previous page
                </Link>
              )}
              {page < data.meta.totalPages && (
                <Link
                  href={`/notifications?page=${page + 1}`}
                  className="button secondary"
                >
                  Next page
                </Link>
              )}
            </nav>
          )}
        </div>
      )}
    </main>
  );
}
