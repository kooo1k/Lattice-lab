// UI-05: what to tell the user for an error message the API client produced. Pure, for tests.

/** A next step for a raw error, or null when the message already says it. */
export function stateHint(message: string): string | null {
  const m = message.toLowerCase();
  if (m.includes('cannot reach the api') || m.includes('(network)'))
    return 'The Lattice API is not answering. Check that it is running, then retry.';
  if (m.includes('insufficient_data')) return 'There is not enough data in this range. Select a longer range and it reruns.';
  if (m.includes('unknown_study')) return 'The API does not offer this study. Remove it, or check the catalogue for one that does.';
  if (m.includes('unknown_instrument') || m.includes('no points')) return 'There is no data for this instrument and range. Try another range or instrument.';
  if (m.includes('invalid_params'))
    return 'The API refused these settings (its reason is below). If they are the catalogue defaults, the problem is on the API side; otherwise remove the item and add it again.';
  if (/returned 5\d\d/.test(m)) return 'The API failed while answering. Retry; if it keeps failing, the API log has the cause.';
  if (m.includes('upstream') || m.includes('rate limit') || m.includes('returned 429'))
    return 'A data source is limiting requests. Wait a moment, then retry.';
  return null;
}

/** "3 of 11 failed" style summary for a toolbar. */
export function failureSummary(total: number, failed: number): string | null {
  if (!failed) return null;
  return failed === total ? `All ${total} failed` : `${failed} of ${total} failed`;
}
