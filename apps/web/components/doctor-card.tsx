'use client';

import { ArrowUpRight, Clock3, MapPin, Star } from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { useState } from 'react';
import type { DoctorCard } from '../lib/contracts';

type CardData = Pick<
  DoctorCard,
  'id' | 'fullName' | 'avatar' | 'specialty' | 'hospitalName' | 'rating'
> &
  Partial<Pick<DoctorCard, 'workingHours' | 'consultationFee'>>;

export function Avatar({
  name,
  source,
}: {
  name: string;
  source: string | null;
}) {
  const [failedSource, setFailedSource] = useState<string>();
  const initials = name
    .replace(/^Dr\.\s*/i, '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join('');
  return (
    <span className="doctor-avatar" aria-hidden="true">
      {source && /^https:\/\//i.test(source) && source !== failedSource ? (
        <Image
          src={source}
          alt=""
          width={64}
          height={64}
          unoptimized
          referrerPolicy="no-referrer"
          onError={() => setFailedSource(source)}
        />
      ) : (
        initials
      )}
    </span>
  );
}

export function feeLabel(amount: string) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'EGP',
    maximumFractionDigits: 2,
  }).format(Number(amount));
}

export function DoctorTile({
  doctor,
  from,
}: {
  doctor: CardData;
  from: string;
}) {
  const href = `/doctors/${doctor.id}?from=${encodeURIComponent(from)}`;
  return (
    <article className="doctor-card">
      <div className="doctor-card-top">
        <Avatar name={doctor.fullName} source={doctor.avatar} />
        <div className="doctor-heading">
          <p className="specialty-label">{doctor.specialty}</p>
          <h3>
            <Link href={href}>{doctor.fullName}</Link>
          </h3>
          <p className="doctor-location">
            <MapPin size={14} aria-hidden="true" /> {doctor.hospitalName}
          </p>
        </div>
      </div>
      <div className="doctor-card-meta">
        <span className="rating">
          <Star size={16} aria-hidden="true" />{' '}
          {doctor.rating > 0 ? (
            <>
              {doctor.rating.toFixed(1)}
              <span className="sr-only"> out of 5</span>
            </>
          ) : (
            'New'
          )}
        </span>
        {doctor.workingHours && (
          <span>
            <Clock3 size={15} aria-hidden="true" /> {doctor.workingHours}
          </span>
        )}
      </div>
      <div className="doctor-card-bottom">
        {doctor.consultationFee !== undefined && (
          <span className="card-fee">
            <span>Consultation</span>
            <strong>{feeLabel(doctor.consultationFee)}</strong>
          </span>
        )}
        <Link
          className="button primary card-action"
          href={href}
          aria-label={`View profile for ${doctor.fullName}`}
        >
          View profile <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
      </div>
    </article>
  );
}
