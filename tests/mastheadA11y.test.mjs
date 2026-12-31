import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('masthead controls align ARIA labels with visible text and expose toggle state', () => {
  const appSource = fs.readFileSync(path.join(repoRoot, 'src/App.jsx'), 'utf8');
  const mastheadMatch = appSource.match(
    /<div className="masthead-actions">[\s\S]*?<\/div>/
  );
  assert.ok(mastheadMatch, 'Expected .masthead-actions block in src/App.jsx');
  const mastheadBlock = mastheadMatch[0];

  // Theme toggle button exposes aria-pressed and aligns aria-label with visible text
  const buttonMatch = mastheadBlock.match(/<button[\s\S]*?<\/button>/);
  assert.ok(buttonMatch, 'Expected theme toggle button in .masthead-actions');
  const buttonMarkup = buttonMatch[0];

  assert.match(
    buttonMarkup,
    /aria-pressed=\{theme === 'dark'\}/,
    'Theme toggle button must expose aria-pressed={theme === "dark"}'
  );
  assert.match(
    buttonMarkup,
    /'Light Ink, switch to light theme'/,
    'Dark mode aria-label must start with visible "Light Ink" text'
  );
  assert.match(
    buttonMarkup,
    /'Dark Ink, switch to dark theme'/,
    'Light mode aria-label must start with visible "Dark Ink" text'
  );
  assert.doesNotMatch(
    buttonMarkup,
    /Toggle Light or Dark Theme/,
    'Mismatched theme aria-label must be removed'
  );
  assert.match(
    buttonMarkup,
    /<Sun[^>]*aria-hidden="true"[^>]*\/>/,
    'Decorative Sun icon must have aria-hidden="true"'
  );
  assert.match(
    buttonMarkup,
    /<Moon[^>]*aria-hidden="true"[^>]*\/>/,
    'Decorative Moon icon must have aria-hidden="true"'
  );

  // Support link derives accessible name from visible text without mismatched aria-label
  const linkMatch = mastheadBlock.match(/<a[\s\S]*?<\/a>/);
  assert.ok(linkMatch, 'Expected support link in .masthead-actions');
  const linkMarkup = linkMatch[0];

  assert.doesNotMatch(
    linkMarkup,
    /aria-label=/,
    'Support link must not override its visible "Buy Me a Coffee" text with aria-label'
  );
  assert.match(
    linkMarkup,
    /<span>Buy Me a Coffee<\/span>/,
    'Support link must keep its visible "Buy Me a Coffee" text'
  );
  assert.match(
    linkMarkup,
    /<Coffee[^>]*aria-hidden="true"[^>]*\/>/,
    'Decorative Coffee icon must have aria-hidden="true"'
  );
});
