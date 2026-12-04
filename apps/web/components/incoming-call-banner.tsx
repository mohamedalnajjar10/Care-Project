'use client';

import { PhoneIncoming, Video, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { Socket } from 'socket.io-client';
import type { CallSession } from '../lib/booking';
import { connectNamespaceSocket } from '../lib/realtime';

export function IncomingCallBanner({ enabled }: { enabled: boolean }) {
  const path = usePathname();
  const [incoming, setIncoming] = useState<CallSession | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let activeSocket: Socket | undefined;

    void connectNamespaceSocket('/calls', controller.signal)
      .then((socket) => {
        if (controller.signal.aborted) {
          socket.disconnect();
          return;
        }
        activeSocket = socket;
        socket.on('call:incoming', (session: CallSession) => {
          if (session.status === 'RINGING' || session.status === 'ACTIVE') {
            setIncoming(session);
          }
        });
        socket.on('call:state', (session: CallSession) => {
          if (session.status === 'ENDED' || session.status === 'MISSED') {
            setIncoming((current) =>
              current?.id === session.id ? null : current,
            );
          }
        });
        socket.on(
          'call:appointment-ended',
          (payload: { appointmentId: string }) => {
            setIncoming((current) =>
              current?.appointmentId === payload.appointmentId ? null : current,
            );
          },
        );
      })
      .catch(() => {
        // Ignore unauthenticated or transient socket errors on shell mount.
      });

    return () => {
      controller.abort();
      activeSocket?.disconnect();
    };
  }, [enabled]);

  if (!incoming || path === `/calls/${incoming.appointmentId}`) return null;

  const isVideo = incoming.callType === 'VIDEO';
  return (
    <aside
      className="incoming-call-banner"
      role="status"
      aria-live="assertive"
      aria-label="Incoming consultation call"
    >
      <div className="incoming-call-copy">
        <span className="incoming-call-icon" aria-hidden="true">
          {isVideo ? <Video size={19} /> : <PhoneIncoming size={19} />}
        </span>
        <div>
          <strong>
            Incoming {isVideo ? 'video' : 'audio'} consultation call
          </strong>
          <p>Your appointment room is live and waiting for you to join.</p>
        </div>
      </div>
      <div className="incoming-call-actions">
        <Link
          href={`/calls/${incoming.appointmentId}`}
          className="button primary"
          onClick={() => setIncoming(null)}
        >
          Answer &amp; join
        </Link>
        <button
          type="button"
          className="button quiet"
          aria-label="Dismiss incoming call notification"
          onClick={() => setIncoming(null)}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
