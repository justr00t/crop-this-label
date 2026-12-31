import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  resolveFocusTargetKey,
  shouldSkipFocusMove
} from '../src/hooks/useWorkbenchAccessibility.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('resolveFocusTargetKey does not steal focus on initial mount or loading -> ready', () => {
  assert.equal(
    resolveFocusTargetKey({
      prevStatus: null,
      nextStatus: 'ready',
      userInitiatedReset: false
    }),
    null
  );
  assert.equal(
    resolveFocusTargetKey({
      prevStatus: 'loading',
      nextStatus: 'ready',
      userInitiatedReset: false
    }),
    null
  );
  assert.equal(
    resolveFocusTargetKey({
      prevStatus: 'ready',
      nextStatus: 'ready',
      userInitiatedReset: false
    }),
    null
  );
});

test('resolveFocusTargetKey moves focus to processingHeading when entering processing', () => {
  for (const prevStatus of ['ready', 'success', 'error']) {
    assert.equal(
      resolveFocusTargetKey({
        prevStatus,
        nextStatus: 'processing',
        userInitiatedReset: false
      }),
      'processingHeading'
    );
  }
});

test('resolveFocusTargetKey moves focus to successHeading on processing -> success', () => {
  assert.equal(
    resolveFocusTargetKey({
      prevStatus: 'processing',
      nextStatus: 'success',
      userInitiatedReset: false
    }),
    'successHeading'
  );
  assert.equal(
    resolveFocusTargetKey({
      prevStatus: 'success',
      nextStatus: 'success',
      userInitiatedReset: false
    }),
    null
  );
});

test('resolveFocusTargetKey moves focus to errorHeading when entering error', () => {
  for (const prevStatus of ['processing', 'ready', 'success']) {
    assert.equal(
      resolveFocusTargetKey({
        prevStatus,
        nextStatus: 'error',
        userInitiatedReset: false
      }),
      'errorHeading'
    );
  }
});

test('resolveFocusTargetKey moves focus to dropzone only on user-initiated reset', () => {
  for (const prevStatus of ['success', 'error', 'processing']) {
    assert.equal(
      resolveFocusTargetKey({
        prevStatus,
        nextStatus: 'ready',
        userInitiatedReset: true
      }),
      'dropzone'
    );
    assert.equal(
      resolveFocusTargetKey({
        prevStatus,
        nextStatus: 'ready',
        userInitiatedReset: false
      }),
      null
    );
  }
});

test('shouldSkipFocusMove skips focus changes when user is in header.app-masthead', () => {
  const mastheadButton = {
    closest(selector) {
      return selector === 'header.app-masthead' ? { tagName: 'HEADER' } : null;
    }
  };
  const workbenchButton = {
    closest() {
      return null;
    }
  };

  assert.equal(shouldSkipFocusMove(mastheadButton), true);
  assert.equal(shouldSkipFocusMove(workbenchButton), false);
  assert.equal(shouldSkipFocusMove(null), false);
});

test('App.jsx mounts persistent polite status live region, preserves role="alert", and index.css defines .sr-only', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  const cssSource = fs.readFileSync(
    path.join(repoRoot, 'src/index.css'),
    'utf8'
  );

  assert.match(
    appSource,
    /className="sr-only"[\s\S]*?role="status"[\s\S]*?aria-live="polite"[\s\S]*?aria-atomic="true"/,
    'App.jsx must mount a persistent visually hidden polite status live region'
  );
  assert.match(
    appSource,
    /className="error-callout"\s+role="alert"/,
    'App.jsx must preserve role="alert" on .error-callout'
  );
  assert.match(
    cssSource,
    /\.sr-only\s*\{/,
    'src/index.css must define a .sr-only utility class'
  );
});
