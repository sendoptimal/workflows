/**
 * @ncb/auth/server — Better Auth server instance.
 *
 * Wires:
 *   - prismaAdapter against @ncb/db
 *   - emailAndPassword with required verification + reset (delivery via
 *     @ncb/auth/mailer → SMTP/Mailpit in dev, console no-op when SMTP_HOST unset)
 *   - socialProviders: Google only for MVP (gated on GOOGLE_CLIENT_ID/SECRET)
 *   - plugins: organization() (with email invitations), passkey(), twoFactor()
 *
 * Mount this via apps/api (Fastify catch-all on /api/auth/*).
 */
import { randomUUID } from 'node:crypto';
import { betterAuth, type Auth as BetterAuthInstance } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import { organization } from 'better-auth/plugins/organization';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { passkey } from '@better-auth/passkey';
import { getPrismaClient } from '@ncb/db';
import { getMailer } from './mailer.js';

interface SocialProviderConfig {
  clientId: string;
  clientSecret: string;
}
interface SocialProviders {
  google?: SocialProviderConfig;
}

function socialProvidersFromEnv(): SocialProviders {
  const providers: SocialProviders = {};
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = process.env;
  if (GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET) {
    providers.google = { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET };
  }
  return providers;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function appUrl(): string {
  return process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
}

let _auth: BetterAuthInstance | undefined;

function buildAuth(): BetterAuthInstance {
  const trustedOrigins = [process.env.NEXT_PUBLIC_APP_URL, process.env.BETTER_AUTH_URL].filter(
    (origin): origin is string => Boolean(origin),
  );
  const mailer = getMailer();

  // Email verification is required in production, but blocks local dev (a fresh
  // account can't sign in until a Mailpit link is clicked, so the app bounces
  // back to /sign-in). Off by default outside production; force on with
  // AUTH_REQUIRE_EMAIL_VERIFICATION=true. When off, sign-up auto-signs-in.
  const requireVerification =
    process.env.AUTH_REQUIRE_EMAIL_VERIFICATION === 'true' || process.env.NODE_ENV === 'production';

  const instance = betterAuth({
    secret: requiredEnv('BETTER_AUTH_SECRET'),
    baseURL: requiredEnv('BETTER_AUTH_URL'),
    trustedOrigins,
    database: prismaAdapter(getPrismaClient(), { provider: 'postgresql' }),
    advanced: { database: { generateId: () => randomUUID() } },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: requireVerification,
      autoSignIn: !requireVerification,
      sendResetPassword: async ({ user, url }) => {
        await mailer.send({
          to: user.email,
          subject: 'Reset your WishupFlow password',
          template: 'reset-password',
          data: { name: user.name ?? '', url },
        });
      },
    },
    emailVerification: {
      sendOnSignUp: requireVerification,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        await mailer.send({
          to: user.email,
          subject: 'Verify your WishupFlow email',
          template: 'verify-email',
          data: { name: user.name ?? '', url },
        });
      },
    },
    socialProviders: socialProvidersFromEnv(),
    plugins: [
      organization({
        sendInvitationEmail: async (data) => {
          const url = `${appUrl()}/accept-invitation?id=${data.id}`;
          await mailer.send({
            to: data.email,
            subject: `You're invited to ${data.organization.name} on WishupFlow`,
            template: 'org-invite',
            data: {
              organizationName: data.organization.name,
              inviterName: data.inviter.user.name ?? '',
              inviterEmail: data.inviter.user.email,
              role: data.role,
              url,
            },
          });
        },
      }),
      passkey(),
      twoFactor(),
    ],
  });

  return instance as unknown as BetterAuthInstance;
}

export function getAuth(): BetterAuthInstance {
  _auth ??= buildAuth();
  return _auth;
}

export type Auth = BetterAuthInstance;
