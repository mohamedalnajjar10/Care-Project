'use client';

import {
  Bell,
  CalendarCheck2,
  CreditCard,
  MessageSquare,
  Star,
  Video,
  X,
} from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import type { NotificationItem } from '../lib/booking';
import { protectedRequest } from '../lib/client-api';
import {
  notificationDescription,
  notificationHref,
  notificationTitle,
  notificationTone,
  type NotificationTone,
} from '../lib/notifications';

const TOAST_DURATION_MS = 5_000;
const EXIT_ANIMATION_MS = 200;
const MAX_VISIBLE_TOASTS = 3;

interface ActiveToast {
  item: NotificationItem;
  paused: boolean;
  exiting: boolean;
  remainingMs: number;
  startedAt: number;
}

const emptySubscribe = () => () => {};

function ToastCategoryIcon({ tone }: { tone: NotificationTone }) {
  switch (tone) {
    case 'message':
      return (
        <span className="toast-icon-message-wrap" aria-hidden="true">
          <MessageSquare size={20} strokeWidth={2} />
          <span className="toast-icon-dot" />
        </span>
      );
    case 'call':
      return <Video size={20} strokeWidth={2} aria-hidden="true" />;
    case 'appointment':
      return <CalendarCheck2 size={20} strokeWidth={2} aria-hidden="true" />;
    case 'payment':
      return <CreditCard size={20} strokeWidth={2} aria-hidden="true" />;
    case 'review':
      return <Star size={20} strokeWidth={2} aria-hidden="true" />;
    default:
      return <Bell size={20} strokeWidth={2} aria-hidden="true" />;
  }
}

export function NotificationToastHost({ role }: { role?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const isClient = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const [toasts, setToasts] = useState<ActiveToast[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());
  const exitTimersRef = useRef<Map<string, number>>(new Map());
  const pathnameRef = useRef(pathname);

  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  const removeToastImmediately = useCallback((id: string) => {
    const t = timersRef.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      timersRef.current.delete(id);
    }
    const e = exitTimersRef.current.get(id);
    if (e !== undefined) {
      window.clearTimeout(e);
      exitTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((entry) => entry.item.id !== id));
  }, []);

  const dismissToast = useCallback(
    (id: string) => {
      const existing = timersRef.current.get(id);
      if (existing !== undefined) {
        window.clearTimeout(existing);
        timersRef.current.delete(id);
      }
      if (exitTimersRef.current.has(id)) return;
      setToasts((prev) =>
        prev.map((entry) =>
          entry.item.id === id ? { ...entry, exiting: true } : entry,
        ),
      );
      const exitTimer = window.setTimeout(() => {
        exitTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((entry) => entry.item.id !== id));
      }, EXIT_ANIMATION_MS);
      exitTimersRef.current.set(id, exitTimer);
    },
    [],
  );

  const scheduleDismiss = useCallback(
    (id: string, delayMs: number) => {
      const existing = timersRef.current.get(id);
      if (existing !== undefined) window.clearTimeout(existing);
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        dismissToast(id);
      }, Math.max(250, delayMs));
      timersRef.current.set(id, timer);
    },
    [dismissToast],
  );

  const pauseToast = useCallback((id: string) => {
    const existing = timersRef.current.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      timersRef.current.delete(id);
    }
    const now = Date.now();
    setToasts((prev) =>
      prev.map((entry) => {
        if (entry.item.id !== id || entry.paused || entry.exiting) return entry;
        const elapsed = now - entry.startedAt;
        return {
          ...entry,
          paused: true,
          remainingMs: Math.max(400, entry.remainingMs - elapsed),
        };
      }),
    );
  }, []);

  const resumeToast = useCallback(
    (id: string) => {
      const now = Date.now();
      let nextDelay = TOAST_DURATION_MS;
      let shouldSchedule = false;
      setToasts((prev) =>
        prev.map((entry) => {
          if (entry.item.id !== id || !entry.paused || entry.exiting) {
            return entry;
          }
          nextDelay = entry.remainingMs;
          shouldSchedule = true;
          return {
            ...entry,
            paused: false,
            startedAt: now,
          };
        }),
      );
      if (shouldSchedule) {
        scheduleDismiss(id, nextDelay);
      }
    },
    [scheduleDismiss],
  );

  useEffect(() => {
    const timers = timersRef.current;
    const exitTimers = exitTimersRef.current;

    const handleIncoming = (event: Event) => {
      const incoming = (
        event as CustomEvent<Partial<NotificationItem> | undefined>
      ).detail;
      if (
        !incoming ||
        typeof incoming.id !== 'string' ||
        typeof incoming.title !== 'string'
      ) {
        return;
      }
      const normalized: NotificationItem = {
        id: incoming.id,
        type: typeof incoming.type === 'string' ? incoming.type : 'DEFAULT',
        title: incoming.title,
        message: typeof incoming.message === 'string' ? incoming.message : '',
        isRead: Boolean(incoming.isRead),
        readAt: typeof incoming.readAt === 'string' ? incoming.readAt : null,
        createdAt:
          typeof incoming.createdAt === 'string'
            ? incoming.createdAt
            : new Date().toISOString(),
        data: incoming.data ?? null,
      };

      const appointmentId =
        typeof normalized.data?.appointmentId === 'string'
          ? normalized.data.appointmentId
          : undefined;
      if (
        normalized.type === 'INCOMING_CALL' &&
        appointmentId &&
        pathnameRef.current === `/calls/${appointmentId}`
      ) {
        return;
      }

      const now = Date.now();
      setToasts((prev) => {
        const deduped = prev.filter((entry) => entry.item.id !== normalized.id);
        const next: ActiveToast[] = [
          {
            item: normalized,
            paused: false,
            exiting: false,
            remainingMs: TOAST_DURATION_MS,
            startedAt: now,
          },
          ...deduped,
        ];
        if (next.length > MAX_VISIBLE_TOASTS) {
          for (const dropped of next.slice(MAX_VISIBLE_TOASTS)) {
            const t = timers.get(dropped.item.id);
            if (t !== undefined) {
              window.clearTimeout(t);
              timers.delete(dropped.item.id);
            }
          }
          return next.slice(0, MAX_VISIBLE_TOASTS);
        }
        return next;
      });
      scheduleDismiss(normalized.id, TOAST_DURATION_MS);
    };

    window.addEventListener('cure:notification-received', handleIncoming);
    return () => {
      window.removeEventListener('cure:notification-received', handleIncoming);
      for (const timer of timers.values()) window.clearTimeout(timer);
      for (const timer of exitTimers.values()) window.clearTimeout(timer);
      timers.clear();
      exitTimers.clear();
    };
  }, [scheduleDismiss]);

  async function openToast(item: NotificationItem) {
    removeToastImmediately(item.id);
    if (!item.isRead) {
      void protectedRequest(`/api/notifications/${item.id}/read`, {
        method: 'PATCH',
      })
        .then(() => {
          window.dispatchEvent(new CustomEvent('cure:notifications-updated'));
        })
        .catch(() => {
          // Best-effort read sync from transient toast.
        });
    }
    const href = notificationHref(item, role);
    if (href) {
      router.push(href);
    } else {
      router.push('/notifications');
    }
  }

  if (!isClient || !toasts.length) return null;

  return createPortal(
    <div
      className="toast-stack"
      role="region"
      aria-label="Live notifications"
      aria-live="polite"
    >
      {toasts.map(({ item, paused, exiting }) => {
        const tone = notificationTone(item.type);
        const title = notificationTitle(item);
        const body = notificationDescription(item);
        return (
          <div
            key={item.id}
            className="notification-toast"
            data-tone={tone}
            data-paused={paused ? 'true' : 'false'}
            data-exiting={exiting ? 'true' : 'false'}
            onMouseEnter={() => pauseToast(item.id)}
            onMouseLeave={() => resumeToast(item.id)}
          >
            <button
              type="button"
              className="notification-toast-body"
              onClick={() => void openToast(item)}
            >
              <span className="toast-icon-badge" data-tone={tone}>
                <ToastCategoryIcon tone={tone} />
              </span>
              <span className="notification-toast-copy">
                <strong dir="auto">{title}</strong>
                {body && <span dir="auto">{body}</span>}
                <small>Just now</small>
              </span>
            </button>
            <button
              type="button"
              className="notification-toast-close"
              aria-label="Dismiss notification"
              onClick={() => dismissToast(item.id)}
            >
              <X size={16} aria-hidden="true" />
            </button>
            <span className="notification-toast-progress-track" aria-hidden="true">
              <span
                className="notification-toast-progress"
                style={{ animationDuration: `${TOAST_DURATION_MS}ms` }}
              />
            </span>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
