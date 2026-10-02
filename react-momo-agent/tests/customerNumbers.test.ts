import assert from 'node:assert/strict';
import test from 'node:test';
import { customerSuggestions, normalizeCustomerNumber, uniqueCustomerNumbers } from '../src/utils/customerNumbers.ts';

test('customer numbers keep leading zeros and deduplicate international aliases', () => {
  assert.equal(normalizeCustomerNumber('+233 24 123 0007'), '0241230007');
  assert.deepEqual(uniqueCustomerNumbers(['0241230007', '+233241230007', '0201234567', '1234', null, 'PIN']), ['0241230007', '0201234567']);
});

test('suggestions filter typed prefixes and show only eight recent numbers', () => {
  const phones = ['0241230007', '0201234567', '0249998888'];
  assert.deepEqual(customerSuggestions(phones, '024'), ['0241230007', '0249998888']);
  assert.deepEqual(customerSuggestions(phones, '+233 24 123'), ['0241230007']);
  assert.deepEqual(customerSuggestions(phones, ''), phones);
  assert.deepEqual(customerSuggestions(phones, 'wrong number'), []);
  assert.deepEqual(customerSuggestions(phones, '055'), []);
  assert.equal(customerSuggestions(Array.from({ length: 12 }, (_, index) => `024123${String(index).padStart(4, '0')}`), '').length, 8);
});
