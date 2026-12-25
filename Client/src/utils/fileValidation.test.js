import assert from 'node:assert/strict';
import test from 'node:test';
import { FILE_VALIDATION_CONSTANTS, validateFilesForUpload } from './fileValidation.js';

test('the client refuses what the server refuses', () => {
  assert.equal(validateFilesForUpload([{ name: 'a.pdf', size: 10 * 1024 * 1024 }]).valid, true);
  assert.match(validateFilesForUpload([{ name: 'a.pdf', size: 10 * 1024 * 1024 + 1 }]).error, /10 ?MB/);
  assert.equal(validateFilesForUpload([{ name: 'a.doc', size: 10 }]).valid, false);
  assert.ok(!FILE_VALIDATION_CONSTANTS.ALLOWED_MIME_TYPES.includes('application/msword'));
});
