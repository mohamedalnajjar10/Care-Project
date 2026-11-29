'use client';

import {
  ArrowLeft,
  ArrowRight,
  Search,
  SlidersHorizontal,
  Stethoscope,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, useTransition, type FormEvent } from 'react';
import { directoryRequest, errorMessage } from '../lib/client-api';
import type { DoctorCard, Page, Specialty } from '../lib/contracts';
import {
  directoryHref,
  directoryParams,
  sortOptions,
  type DirectoryQuery,
} from '../lib/directory-query';
import { DoctorTile } from './doctor-card';

export function Directory({ query }: { query: DirectoryQuery }) {
  const router = useRouter();
  const [searchTerm, setSearchTerm] = useState(query.searchTerm);
  const [isPending, startTransition] = useTransition();
  const [results, setResults] = useState<Page<DoctorCard>>();
  const [specialties, setSpecialties] = useState<Specialty[]>([]);
  const [failure, setFailure] = useState('');
  const [specialtyFailure, setSpecialtyFailure] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const params = directoryParams(query);
  const href = directoryHref(query);

  useEffect(() => {
    const controller = new AbortController();
    directoryRequest<Page<Specialty>>('/specialties', {
      signal: controller.signal,
    })
      .then((page) => setSpecialties(page.data))
      .catch(() => {
        if (!controller.signal.aborted) setSpecialtyFailure(true);
      });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    const controller = new AbortController();
    directoryRequest<Page<DoctorCard>>(params ? `?${params}` : '', {
      signal: controller.signal,
    })
      .then(setResults)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailure(errorMessage(error));
      });
    return () => controller.abort();
  }, [params, attempt]);

  function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const next = directoryHref({
      ...query,
      searchTerm: searchTerm.trim(),
      page: 1,
    });
    if (next !== href) startTransition(() => router.push(next));
  }

  function retry() {
    setResults(undefined);
    setFailure('');
    setSpecialtyFailure(false);
    setAttempt((value) => value + 1);
  }

  const hasFilters = !!(
    query.searchTerm ||
    query.specialtyId ||
    query.sortBy !== 'newest'
  );
  const count = results?.meta.total ?? 0;
  return (
    <main id="main" className="shell directory">
      <section className="directory-intro">
        <div>
          <h1>Find a doctor</h1>
          <p>
            Search by name, specialty, or clinic to find the right doctor for
            you.
          </p>
        </div>
        <div className="intro-art" aria-hidden="true">
          <Stethoscope size={78} strokeWidth={1.05} />
        </div>
      </section>

      <section aria-label="Search and filters" className="directory-filters">
        <form onSubmit={search} className="search-form" role="search">
          <div className="search-input">
            <Search size={21} aria-hidden="true" />
            <label className="sr-only" htmlFor="search">
              Search doctors
            </label>
            <input
              id="search"
              type="search"
              placeholder="Search by doctor, specialty, or clinic"
              maxLength={100}
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <button className="button primary" type="submit" disabled={isPending}>
            Search
          </button>
        </form>
        <div className="specialty-section">
          <h2>Choose a specialty</h2>
          {specialtyFailure ? (
            <p className="small-state" role="status">
              Specialties could not be loaded.{' '}
              <button type="button" className="text-button" onClick={retry}>
                Try again
              </button>
            </p>
          ) : (
            <div className="chips" aria-label="Specialty">
              <Link
                className="chip"
                aria-current={!query.specialtyId ? 'true' : undefined}
                href={directoryHref({ ...query, specialtyId: '', page: 1 })}
              >
                All specialties
              </Link>
              {specialties.map((specialty) => (
                <Link
                  key={specialty.id}
                  className="chip"
                  aria-current={
                    query.specialtyId === specialty.id ? 'true' : undefined
                  }
                  href={directoryHref({
                    ...query,
                    specialtyId: specialty.id,
                    page: 1,
                  })}
                >
                  {specialty.name}
                </Link>
              ))}
            </div>
          )}
        </div>
      </section>

      <section
        className="results"
        aria-labelledby="results-title"
        aria-busy={!results && !failure}
      >
        <div className="results-header">
          <div>
            <h2 id="results-title">
              Doctors{query.searchTerm && ` for “${query.searchTerm}”`}
            </h2>
            <p role="status">
              {results
                ? `${count} ${count === 1 ? 'result' : 'results'}`
                : failure
                  ? 'Search unavailable'
                  : 'Finding doctors…'}
            </p>
          </div>
          <label className="sort-control">
            <SlidersHorizontal size={16} aria-hidden="true" />
            <span>Sort by</span>
            <select
              value={query.sortBy}
              onChange={(e) =>
                router.push(
                  directoryHref({ ...query, sortBy: e.target.value, page: 1 }),
                )
              }
            >
              {sortOptions.map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
        {failure ? (
          <div className="state-panel" role="alert">
            <h3>We couldn’t load the directory</h3>
            <p>{failure}</p>
            <button className="button secondary" onClick={retry}>
              Try again
            </button>
          </div>
        ) : !results ? (
          <div className="doctor-grid" aria-hidden="true">
            {Array.from({ length: 3 }, (_, i) => (
              <div key={i} className="skeleton doctor-card" />
            ))}
          </div>
        ) : !results.data.length ? (
          <div className="state-panel">
            <Search size={28} aria-hidden="true" />
            <h3>No doctors found</h3>
            <p>
              {query.page > 1
                ? 'There are no doctors on this page.'
                : hasFilters
                  ? 'Try a different search term or specialty.'
                  : 'Check back as more doctors join the directory.'}
            </p>
            {hasFilters || query.page > 1 ? (
              <Link className="button secondary" href="/doctors">
                Show all doctors
              </Link>
            ) : null}
          </div>
        ) : (
          <>
            <div className="doctor-grid">
              {results.data.map((doctor) => (
                <DoctorTile key={doctor.id} doctor={doctor} from={href} />
              ))}
            </div>
            {results.meta.totalPages > 1 && (
              <nav className="pagination" aria-label="Doctor results pages">
                {query.page > 1 && (
                  <Link
                    className="button secondary"
                    href={directoryHref({ ...query, page: query.page - 1 })}
                  >
                    <ArrowLeft size={16} aria-hidden="true" /> Previous page
                  </Link>
                )}
                <span>
                  Page {query.page} of {results.meta.totalPages}
                </span>
                {query.page < results.meta.totalPages && (
                  <Link
                    className="button secondary"
                    href={directoryHref({ ...query, page: query.page + 1 })}
                  >
                    Next page <ArrowRight size={16} aria-hidden="true" />
                  </Link>
                )}
              </nav>
            )}
          </>
        )}
      </section>
    </main>
  );
}
