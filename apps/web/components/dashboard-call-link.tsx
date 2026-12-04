'use client';

import Link from 'next/link';
import { Video } from 'lucide-react';
import { useEffect, useState } from 'react';
import { canAccessCallWindow } from '../lib/booking';
import type { DoctorAppointment } from '../lib/dashboard';

export function DashboardCallLink({
  appointment,
  asOf,
}: {
  appointment: DoctorAppointment;
  asOf: string;
}) {
  const [now, setNow] = useState(() => Date.parse(asOf));
  const { appointmentDate, status, paid, id } = appointment;
  useEffect(() => {
    if (!paid || (status !== 'CONFIRMED' && status !== 'RESCHEDULED')) return;
    const interval = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(interval);
  }, [paid, status]);

  const ready = canAccessCallWindow(
    {
      status,
      appointmentDate,
      payment: paid ? { status: 'COMPLETED' } : null,
    },
    now,
  );

  if (!ready) return null;
  return (
    <Link className="button primary" href={'/calls/' + id}>
      <Video size={17} aria-hidden="true" /> Join call
    </Link>
  );
}
