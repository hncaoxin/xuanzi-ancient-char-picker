import test from 'node:test';
import assert from 'node:assert/strict';
import { cmpVersion, normalizeVersion, isPrerelease } from '../src/versionCompare.js';

test('semver: stable beats prerelease of same version', () => {
  assert.equal(cmpVersion('1.1.0-beta.1', '1.1.0'), -1);
  assert.equal(cmpVersion('1.1.0', '1.1.0-beta.1'), 1);
});

test('semver: build metadata ignored', () => {
  assert.equal(cmpVersion('1.0.0+2', '1.0.0+1'), 0);
  assert.equal(cmpVersion('1.0.0+build.2', '1.0.0+build.1'), 0);
});

test('semver: normal ordering', () => {
  assert.equal(cmpVersion('1.2.3', '1.2.4'), -1);
  assert.equal(cmpVersion('2.0.0', '1.9.9'), 1);
  assert.equal(cmpVersion('v1.2.3', '1.2.3'), 0);
});

test('semver: prerelease ordering', () => {
  assert.equal(cmpVersion('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(cmpVersion('1.0.0-rc.1', '1.0.0-beta.9'), 1);
});

test('normalizeVersion accepts v prefix and trims', () => {
  assert.equal(normalizeVersion(' v1.2.3 '), '1.2.3');
  assert.equal(isPrerelease('1.0.0-beta.1'), true);
  assert.equal(isPrerelease('1.0.0'), false);
});
