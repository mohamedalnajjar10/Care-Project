import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Directory } from '../../../components/directory';
import {
  directoryHref,
  parseDirectoryQuery,
} from '../../../lib/directory-query';
import { accessToken, refreshToken, sessionRole } from '../../../lib/server-api';

export const metadata: Metadata = { title: 'Find a doctor' };

export default async function DoctorsPage({
  searchParams,
}: PageProps<'/doctors'>) {
  const query = parseDirectoryQuery(await searchParams);
  const destination = directoryHref(query);
  if (!(await accessToken()) && !(await refreshToken())) {
    redirect(`/sign-in?next=${encodeURIComponent(destination)}`);
  }
  const role = await sessionRole();
  if (role === 'DOCTOR') redirect('/doctor');
  if (role === 'ADMIN') redirect('/admin');
  return <Directory key={destination} query={query} />;
}
