import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isOfficialAccount } from '../src/shared/official.ts';

test('official mark is tied to the account id, not to a nickname', () => {
  assert.equal(isOfficialAccount('12ea0bf2-dd29-4860-bd20-2dac33067ac7'), true);
  for (const id of ['공식_블록러쉬', '00000000-0000-4000-8000-00000000000a', '', null, undefined]) assert.equal(isOfficialAccount(id), false);
});
