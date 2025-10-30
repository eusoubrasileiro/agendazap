import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveServiceByName } from '../src/langchain/calendar-tools/services';

const services = [
  { id: 'svc1', name: 'Corte Feminino', duration: 60 },
  { id: 'svc2', name: 'Coloração', duration: 120 },
  { id: 'svc3', name: 'Manicure', duration: 45 },
] as const;

test('services: exact match returns service and duration', () => {
  const r = resolveServiceByName(services as any, 'Corte Feminino');
  assert('service' in r);
  assert.equal(r.service.duration, 60);
  assert.equal(r.service.name, 'Corte Feminino');
});

test('services: accent-insensitive match resolves correctly', () => {
  const r = resolveServiceByName(services as any, 'Coloracao'); // no accent
  assert('service' in r);
  assert.equal(r.service.duration, 120);
  assert.equal(r.service.name, 'Coloração');
});

test('services: startsWith match resolves when unique', () => {
  const r = resolveServiceByName(services as any, 'Corte');
  assert('service' in r);
  assert.equal(r.service.name, 'Corte Feminino');
});

test('services: contains match resolves when unique', () => {
  const r = resolveServiceByName(services as any, 'nicu');
  assert('service' in r);
  assert.equal(r.service.name, 'Manicure');
});

test('services: ambiguous input returns suggestions', () => {
  const r = resolveServiceByName(services as any, 'Co'); // matches Corte and Coloração
  assert('error' in r);
  assert(r.suggestions && r.suggestions.length >= 2);
  assert(r.suggestions!.some(s => s.includes('Corte')));
  assert(r.suggestions!.some(s => s.includes('Coloração')));
});

test('services: unknown returns top suggestions', () => {
  const r = resolveServiceByName(services as any, 'XYZ');
  assert('error' in r);
  assert(r.suggestions && r.suggestions.length > 0);
});

