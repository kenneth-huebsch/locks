import { useState } from 'react';

const PRESETS = [
  { label: 'Before Wild Card', now: '2026-01-09T18:00:00.000Z' },
  { label: 'After Wild Card', now: '2026-01-13T18:00:00.000Z' },
  { label: 'After Divisional', now: '2026-01-19T18:00:00.000Z' },
  { label: 'After Conference', now: '2026-01-26T18:00:00.000Z' },
  { label: 'After Super Bowl', now: '2026-02-09T18:00:00.000Z' },
] as const;

export interface PreviewClockProps {
  accessToken: string;
  apiBaseUrl?: string;
  onChanged: () => Promise<void>;
}

export function PreviewClock({
  accessToken,
  apiBaseUrl = '/api',
  onChanged,
}: PreviewClockProps) {
  const [message, setMessage] = useState('Preview clock uses real time until you set it.');
  const [busy, setBusy] = useState(false);

  async function send(path: string, method: string, body?: unknown): Promise<void> {
    setBusy(true);
    try {
      const response = await fetch(`${apiBaseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(text || `Request failed (${response.status})`);
      }
      setMessage(text);
      await onChanged();
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : 'Preview action failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-8 rounded-lg border border-amber-300 bg-amber-50 p-4">
      <h2 className="text-sm font-black uppercase tracking-wide text-amber-950">
        Preview clock
      </h2>
      <p className="mt-1 text-sm text-amber-950">
        This control exists only on the preview site. It sets the time used for
        kickoff locks, hidden picks, burns, and grading.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {PRESETS.map((preset) => (
          <button
            className="rounded border border-amber-700 bg-white px-3 py-1 text-sm font-semibold text-amber-950 disabled:opacity-50"
            disabled={busy}
            key={preset.label}
            onClick={() => void send('/preview/clock', 'PUT', { now: preset.now })}
            type="button"
          >
            {preset.label}
          </button>
        ))}
        <button
          className="rounded bg-amber-900 px-3 py-1 text-sm font-semibold text-white disabled:opacity-50"
          disabled={busy}
          onClick={() => void send('/preview/grade', 'POST')}
          type="button"
        >
          Grade now
        </button>
      </div>
      <p className="mt-3 break-all text-xs text-amber-950" role="status">
        {message}
      </p>
    </section>
  );
}
