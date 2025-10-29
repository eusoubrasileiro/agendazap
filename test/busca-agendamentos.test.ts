import test from 'node:test';
import assert from 'node:assert/strict';
import { formatEventForViewer } from '../src/langchain/calendar-tools/utils';

const mkEvent = (id: string, summary: string, costumerId?: string) => ({
  id,
  summary,
  start: { dateTime: '2025-01-01T09:00:00Z' },
  end: { dateTime: '2025-01-01T10:00:00Z' },
  extendedProperties: costumerId ? { private: { costumer_id: costumerId } } : undefined,
} as any);

test('formatEventForViewer: shows summary for own events', () => {
  const ev = mkEvent('1', 'Corte Feminino - Ana', 'cust-1');
  const s = formatEventForViewer(ev, 'cust-1');
  assert(s.includes('Corte Feminino - Ana'));
  assert(s.includes('ID - 1'));
});

test('formatEventForViewer: masks summary for events of others', () => {
  const ev = mkEvent('2', 'Coloração - Maria', 'cust-2');
  const s = formatEventForViewer(ev, 'cust-1');
  assert(s.includes('informação-privada'));
  assert(!s.includes('Coloração - Maria'));
  assert(s.includes('ID - 2'));
});

test('formatEventForViewer: masks when no owner metadata present', () => {
  const ev = mkEvent('3', 'Manicure - Carla');
  const s = formatEventForViewer(ev, 'cust-1');
  assert(s.includes('informação-privada'));
  assert(!s.includes('Manicure - Carla'));
  assert(s.includes('ID - 3'));
});

