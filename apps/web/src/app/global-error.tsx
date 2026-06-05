'use client';

export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ padding: '4rem', fontFamily: 'system-ui, sans-serif' }}>
        <h1>Application error</h1>
        <p>Please reload the page.</p>
        <button type="button" onClick={reset}>
          Retry
        </button>
      </body>
    </html>
  );
}
