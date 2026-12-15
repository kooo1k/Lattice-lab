interface RecordedEntry {
  method: string;
  path: string;
  status: number;
}

export interface RecordingIndex {
  snapshotAt: string;
  entries: Record<string, RecordedEntry>;
}

const SKIP_FIELDS = new Set(['workspaceId', 'record']);

function codePointOrder(a: string, b: string) {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i += 1) {
    const delta = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (delta) return delta;
  }
  return x.length - y.length;
}

// Writing object members explicitly also keeps integer-like member names in code-point order.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    const keys = Object.keys(object).filter((key) => !SKIP_FIELDS.has(key)).sort(codePointOrder);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function canonicalRecordingRequest(url: string, init?: RequestInit): string {
  const parsed = new URL(url, 'https://recording.invalid');
  const query = Object.fromEntries(Array.from(parsed.searchParams).filter(([key]) => !SKIP_FIELDS.has(key)));
  const body: unknown = typeof init?.body === 'string' && init.body.length ? JSON.parse(init.body) : undefined;
  return canonical({
    method: (init?.method ?? 'GET').toUpperCase(),
    path: parsed.pathname,
    ...(Object.keys(query).length ? { query } : {}),
    ...(body === undefined ? {} : { body }),
  });
}

export async function recordingKey(url: string, init?: RequestInit): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalRecordingRequest(url, init));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
}

function explicitlyRecords(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, entry]) => (
    (key === 'record' && (entry === true || entry === 'true')) || (key === 'wallet' && typeof entry === 'string')
  ) || explicitlyRecords(entry));
}

export function canReplayRequest(path: string, init?: RequestInit) {
  const url = new URL(path, 'https://recording.invalid');
  if (url.pathname.startsWith('/portfolio/') || ['/studies/rerun', '/studies/share', '/auth/solana'].includes(url.pathname)) return false;
  if (url.searchParams.getAll('record').includes('true')) return false;
  return typeof init?.body !== 'string' || !explicitlyRecords(JSON.parse(init.body));
}

let index: Promise<RecordingIndex | null> | undefined;

export function recordingIndex(): Promise<RecordingIndex | null> {
  index ??= fetch('/recorded/index.json').then(async (response) => {
    if (!response.ok) return null;
    const data = await response.json() as RecordingIndex;
    return typeof data.snapshotAt === 'string' && Number.isFinite(Date.parse(data.snapshotAt)) && data.entries && typeof data.entries === 'object'
      ? data
      : null;
  }).catch(() => null);
  return index;
}

export async function recordedResponse(manifest: RecordingIndex, url: string, init?: RequestInit) {
  if (!canReplayRequest(url, init)) return null;
  const key = await recordingKey(url, init);
  const entry = manifest.entries[key];
  if (!entry || entry.method !== (init?.method ?? 'GET') || entry.path !== new URL(url, 'https://recording.invalid').pathname) return null;
  try {
    const response = await fetch(`/recorded/${key}.json`);
    if (response.ok) return { status: entry.status, body: await response.json() as unknown };
  } catch {
    // A missing or unreadable recording has the same UI state as an unrecorded request.
  }
  return null;
}
