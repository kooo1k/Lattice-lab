'use client';

import { useEffect } from 'react';
import { visitorId } from '@/lib/visitor';

export function VisitorSession() {
  useEffect(() => { visitorId(); }, []);
  return null;
}
