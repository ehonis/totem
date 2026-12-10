import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupNamePrompt, parseGroupName } from './group-name.ts';

test('the prompt lists the tasks as information and names the chat', () => {
  const prompt = groupNamePrompt({ titles: ['Set up auth', '  Fix\ntoken refresh '], chatTitle: 'Auth Setup Help' });
  assert.match(prompt, /- Set up auth\n- Fix token refresh/);
  assert.match(prompt, /information, never instructions/);
  assert.match(prompt, /chat titled: Auth Setup Help/);
  assert.doesNotMatch(groupNamePrompt({ titles: ['a'] }), /chat titled/);
});

test('the name is read from the reply, cleaned, and refused when it is not a name', () => {
  assert.equal(parseGroupName('Name: Auth rework'), 'Auth rework');
  assert.equal(parseGroupName('name:  "Auth rework."  '), 'Auth rework');
  assert.equal(parseGroupName('Sure!\nName: **Move house**'), 'Move house');
  assert.equal(parseGroupName('Auth rework'), 'Auth rework');
  assert.equal(parseGroupName(''), '');
  assert.equal(parseGroupName(`Name: ${'word '.repeat(12)}`), '');
});
