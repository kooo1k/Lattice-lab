const REASONS: Record<string, string> = {
  upstream_error: 'Data provider error',
  not_connected: 'Not connected',
  degraded: 'Degraded',
  snapshot_unavailable: 'Snapshot unavailable',
  insufficient_data: 'Insufficient data',
  unknown_instrument: 'Unknown instrument',
  unknown_study: 'Unknown study',
  invalid_workspace: 'Workspace refused',
};

export function reasonLabel(reason: string): string {
  if (/^Hourly history unavailable\b/i.test(reason)) return 'No hourly history';
  if (Object.hasOwn(REASONS, reason)) return REASONS[reason];
  return reason.replace(/\b[a-z]+(?:_[a-z]+)+\b/g, (code) =>
    Object.hasOwn(REASONS, code) ? REASONS[code] : code.replace(/_/g, ' '),
  );
}
