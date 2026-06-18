'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authClient } from '@ncb/auth/client';
import { Button } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/Card';
import { Input } from '../../../components/ui/Input';
import { useToast } from '../../../components/ui/Toast';

export default function SignUpPage() {
  const router = useRouter();
  const { success, error: toastError } = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await authClient.signUp.email({
        email,
        password,
        name,
        callbackURL: '/dashboard',
      });
      if (res.error) {
        const message = res.error.message ?? 'Sign-up failed';
        setError(message);
        toastError(message);
        return;
      }
      success(`We sent a verification link to ${email}. Open it to finish signing up.`);
      setTimeout(() => {
        router.push('/sign-in');
      }, 1500);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Sign-up failed';
      setError(message);
      toastError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="w-full max-w-sm p-8 shadow-float">
      <form
        onSubmit={(e) => {
          void onSubmit(e);
        }}
        className="space-y-5"
      >
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Create your account</h1>
          <p className="mt-1 text-sm text-muted-foreground">Start building flows in minutes.</p>
        </div>
        <Input
          label="Name"
          name="name"
          required
          autoFocus
          value={name}
          onChange={(e) => {
            setName(e.target.value);
          }}
        />
        <Input
          label="Email"
          name="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
          }}
        />
        <Input
          label="Password"
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          hint="At least 8 characters."
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
          error={error ?? undefined}
        />
        <Button type="submit" loading={busy} className="w-full">
          {busy ? 'Creating…' : 'Create account'}
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          Already have one?{' '}
          <Link
            href="/sign-in"
            className="font-medium text-primary underline-offset-2 hover:underline"
          >
            Sign in
          </Link>
        </p>
      </form>
    </Card>
  );
}
