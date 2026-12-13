// "Share as Blink" (PF-11): a saved hypothesis result is shared through the API's Solana Action. The run returns
// blinkUrl (a dial.to link wrapping solana-action:<action URL>); GET on the action URL returns what a Blink client
// shows: title, description, icon and buttons. Nothing here builds a Blink of its own.

/** The Solana Action URL inside a Blink link, or null when the link does not carry one. */
export function actionUrlOf(blinkUrl: string | null | undefined): string | null {
  if (!blinkUrl) return null;
  try {
    const u = new URL(blinkUrl);
    const raw = u.searchParams.get('action');
    if (!raw) return u.protocol === 'solana-action:' ? httpUrl(blinkUrl.slice('solana-action:'.length)) : null;
    const target = raw.startsWith('solana-action:') ? raw.slice('solana-action:'.length) : raw;
    const t = new URL(target);
    return t.protocol === 'https:' || t.protocol === 'http:' ? t.toString() : null;
  } catch {
    return null;
  }
}

/** The URL when it is a plain web address (http or https), else null: links from the API are opened only then. */
export function httpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Blink clients fetch the action from the open web, so a local API address cannot be opened from them. */
export function isLocalAction(actionUrl: string | null): boolean {
  if (!actionUrl) return false;
  try {
    const h = new URL(actionUrl).hostname;
    return h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h.endsWith('.local');
  } catch {
    return false;
  }
}

export interface ActionPreview {
  title: string;
  description: string;
  icon: string | null;
  buttons: string[];
}

/** The fields a Blink client renders, from the action's GET response; null when it is not an action. */
export function parseAction(json: unknown): ActionPreview | null {
  if (!json || typeof json !== 'object') return null;
  const a = json as { type?: unknown; title?: unknown; description?: unknown; icon?: unknown; label?: unknown; links?: { actions?: unknown } };
  if (a.type !== 'action' || typeof a.title !== 'string') return null;
  const linked = Array.isArray(a.links?.actions) ? (a.links!.actions as { label?: unknown }[]).map((x) => (typeof x?.label === 'string' ? x.label : '')).filter(Boolean) : [];
  return {
    title: a.title,
    description: typeof a.description === 'string' ? a.description : '',
    icon: typeof a.icon === 'string' ? a.icon : null,
    buttons: linked.length ? linked : typeof a.label === 'string' ? [a.label] : [],
  };
}

/** The claim a workbench pair is shared as: "<driver> predicts <outcome>", in the names the parser knows. */
export function pairClaim(driver: string, outcome: string): string {
  return `${driver} predicts ${outcome}`;
}

export const WEEKEND_CLAIM = 'Weekend trading in tokenized NVIDIA predicts Monday’s open';
/** The weekend claim for one tokenized stock, named by its symbol as the API lists it. */
export const weekendClaim = (symbol: string) => `Weekend trading in ${symbol} predicts Monday’s open`;
