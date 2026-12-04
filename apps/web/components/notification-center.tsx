'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { NotificationsPage } from '../lib/booking';
import { errorMessage, protectedRequest } from '../lib/client-api';
import { connectNamespaceSocket } from '../lib/realtime';

export function NotificationCenter({ page }: { page: number }) {
  const [data, setData] = useState<NotificationsPage>();
  const [error, setError] = useState('');
  const [mutating, setMutating] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let socket: { on: (e: string, cb: () => void) => void; disconnect: () => void } | undefined;

    protectedRequest<NotificationsPage>(`/api/notifications?page=${page}&limit=20`, {
      signal: controller.signal,
    })
      .then((result) => {
        setData(result);
        window.dispatchEvent(new CustomEvent('cure:notifications-updated'));
      })
      .catch((problem: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(problem));
      });

    void connectNamespaceSocket('/notifications', controller.signal)
      .then((client) => {
        if (controller.signal.aborted) {
          client.disconnect();
          return;
        }
        socket = client;
        socket.on('notification', () => {
          setAttempt((v) => v + 1);
        });
      })
      .catch(() => {
        // Real-time stream is progressive; manual refresh stays available.
      });

    return () => {
      controller.abort();
      socket?.disconnect();
    };
  }, [page, attempt]);

  function reload() {
    setError('');
    setAttempt((v) => v + 1);
  }

  async function markRead(id: string) {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      await protectedRequest(`/api/notifications/${id}/read`, {
        method: 'PATCH',
      });
      window.dispatchEvent(new CustomEvent('cure:notifications-updated'));
      reload();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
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
      window.dispatchEvent(new CustomEvent('cure:notifications-updated'));
      reload();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  async function remove(id: string) {
    if (mutating) return;
    setMutating(true);
    setError('');
    try {
      await protectedRequest(`/api/notifications/${id}`, {
        method: 'DELETE',
      });
      window.dispatchEvent(new CustomEvent('cure:notifications-updated'));
      reload();
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setMutating(false);
    }
  }

  return (
    <main id="main" className="shell directory">
      <div className="booking-actions">
        <h1>Notifications</h1>
        {data && data.meta.unreadCount > 0 && (
          <button
            type="button"
            className="button secondary"
            disabled={mutating}
            onClick={() => void markAllRead()}
          >
            Mark all as read ({data.meta.unreadCount})
          </button>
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
      ) : !data.data.length ? (
        <div className="state-panel">
          <h2>No notifications yet</h2>
          <p>Booking, payment, message, and call alerts appear here.</p>
        </div>
      ) : (
        <div className="appointment-list">
          <ul className="notifications-list">
            {data.data.map((item) => {
              const appointmentId =
                typeof item.data?.appointmentId === 'string'
                  ? item.data.appointmentId
                  : undefined;
              const conversationId =
                typeof item.data?.conversationId === 'string'
                  ? item.data.conversationId
                  : undefined;
              return (
                <li
                  key={item.id}
                  className={`notification-row ${
                    item.isRead ? '' : 'notification-unread'
                  }`}
                >
                  <div>
                    <strong>{item.title}</strong>
                    <p>{item.message}</p>
                    <time dateTime={item.createdAt} className="muted-note">
                      {new Intl.DateTimeFormat('en', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }).format(new Date(item.createdAt))}
                    </time>
                  </div>
                  <div className="booking-actions">
                    {conversationId && (
                      <Link
                        href={`/messages?conversationId=${encodeURIComponent(conversationId)}`}
                        className="button quiet"
                      >
                        Open chat
                      </Link>
                    )}
                    {appointmentId && item.type === 'INCOMING_CALL' && (
                      <Link
                        href={`/calls/${appointmentId}`}
                        className="button primary"
                      >
                        Join call
                      </Link>
                    )}
                    {!item.isRead && (
                      <button
                        type="button"
                        className="button secondary"
                        disabled={mutating}
                        onClick={() => void markRead(item.id)}
                      >
                        Mark read
                      </button>
                    )}
                    <button
                      type="button"
                      className="button quiet"
                      disabled={mutating}
                      onClick={() => void remove(item.id)}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          <nav className="booking-actions" aria-label="Notification pages">
            {page > 1 && (
              <Link href={`/notifications?page=${page - 1}`}>
                Previous page
              </Link>
            )}
            {page < data.meta.totalPages && (
              <Link href={`/notifications?page=${page + 1}`}>Next page</Link>
            )}
          </nav>
        </div>
      )}
    </main>
  );
}
