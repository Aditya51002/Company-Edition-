import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, parseEmployeeCsv, toCsv } from './csv.js';

test('parseCsv handles quotes, escaped quotes, commas, newlines in fields, CRLF and a BOM', () => {
  const text = '\uFEFFa,b,c\r\n"x, y","say ""hi""","multi\nline"\n\n1,,3';
  assert.deepEqual(parseCsv(text), [
    ['a', 'b', 'c'],
    ['x, y', 'say "hi"', 'multi\nline'],
    ['1', '', '3'],
  ]);
});

test('toCsv round-trips through parseCsv', () => {
  const rows = [['loginId', 'temporaryPassword'], ['ann', 'a,"b"'], ['bob', 'plain']];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
});

test('parseEmployeeCsv validates rows and flags duplicates within the file', () => {
  const { rows } = parseEmployeeCsv('name,loginId,email,orgRole,departments\nAnn,Ann,ann@x.io,,Eng;Ops\nBad,no spaces,,,\nAgain,ann,,,\nBoss,boss,,emperor,');
  assert.deepEqual(rows[0], { line: 2, name: 'Ann', loginId: 'ann', email: 'ann@x.io', orgRole: 'employee', departments: ['Eng', 'Ops'], errors: [] });
  assert.match(rows[1].errors[0], /Login ID/);
  assert.match(rows[2].errors[0], /Duplicate login ID/);
  assert.match(rows[3].errors[0], /orgRole/);
});

test('parseEmployeeCsv requires name and loginId columns', () => {
  assert.ok(parseEmployeeCsv('email\nx@y.z').error);
  assert.ok(parseEmployeeCsv('').error);
});

test('parseEmployeeCsv rejects an email over 254 characters without running the slow pattern', () => {
  const started = performance.now();
  const { rows } = parseEmployeeCsv(`name,loginId,email\nA,aaa,a@${'.'.repeat(30000)} x`);
  assert.ok(rows[0].errors.includes('Invalid email'));
  assert.ok(performance.now() - started < 100);
});

test('toCsv neutralizes spreadsheet formulas but preserves password credentials', () => {
  const csv = toCsv([['name', 'temporaryPassword', 'email'], ['=1+1', '=PasswordValue', '@example.test']]);
  assert.equal(csv, "name,temporaryPassword,email\r\n'=1+1,=PasswordValue,'@example.test\r\n");
});
