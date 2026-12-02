import assert from 'node:assert/strict';
import { test } from 'node:test';
import { workspaceNavigation } from '../src/workspace-navigation.ts';

test('workspace navigation admits same-origin web pages and hands off only HTTPS links', () => {
  const origin = 'http://localhost:12345';
  assert.equal(workspaceNavigation(`${origin}/local`, origin), 'workspace');
  assert.equal(workspaceNavigation('https://docs.example.com/help', origin), 'external');

  for (const target of [
    'invalid URL',
    'file:///tmp/data',
    'example-app://open',
    'http://docs.example.com',
    `blob:${origin}/data`,
    'https://user:password@docs.example.com',
  ]) {
    assert.equal(workspaceNavigation(target, origin), 'deny', target);
  }
});
