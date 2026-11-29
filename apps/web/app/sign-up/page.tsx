import type { Metadata } from 'next';
import { AuthForm } from '../../components/auth-form';
import { safeDestination } from '../../lib/contracts';

export const metadata: Metadata = { title: 'Sign up' };

export default async function SignUpPage({
  searchParams,
}: PageProps<'/sign-up'>) {
  const { next } = await searchParams;
  return (
    <AuthForm
      mode="sign-up"
      destination={safeDestination(typeof next === 'string' ? next : null)}
    />
  );
}
