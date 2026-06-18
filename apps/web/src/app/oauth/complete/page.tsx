'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';

/**
 * Lightweight page rendered inside the OAuth popup after the API callback
 * saves the connection and redirects here. Because this page is served on the
 * same origin as the opener (the main app), `window.opener.postMessage` works
 * reliably regardless of Cross-Origin-Opener-Policy settings.
 */
function OAuthComplete() {
  const params = useSearchParams();
  const connectionId = params.get('connectionId');
  const packKey = params.get('packKey');
  const name = params.get('name');

  useEffect(() => {
    if (connectionId) {
      try {
        (window.opener as Window | null)?.postMessage(
          { type: 'ncb.oauth.success', connectionId, packKey, name },
          window.location.origin,
        );
      } catch {
        // opener already closed — nothing to do
      }
    }
    window.close();
  }, [connectionId, packKey, name]);

  return (
    <div className="flex min-h-screen items-center justify-center">
      <p className="text-sm text-muted-foreground">
        Connection saved. This window will close automatically.
      </p>
    </div>
  );
}

export default function OAuthCompletePage() {
  return (
    <Suspense>
      <OAuthComplete />
    </Suspense>
  );
}
