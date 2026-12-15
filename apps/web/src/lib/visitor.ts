export const VISITOR_KEY = 'lattice.visitor';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let visitor: string | undefined;

export function visitorId(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  if (visitor) return visitor;

  try {
    const stored = window.localStorage.getItem(VISITOR_KEY);
    if (stored && UUID.test(stored)) return (visitor = stored);
  } catch {
    // The current page session can still use an in-memory ID.
  }

  visitor = window.crypto.randomUUID();
  try {
    window.localStorage.setItem(VISITOR_KEY, visitor);
  } catch {
    // Keep using the same ID until the page session ends.
  }
  return visitor;
}
