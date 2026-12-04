import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  bumpFor,
  classify,
  hashDirectory,
  hashPublishedFiles,
  insertChangelogEntry,
  nextVersion,
  notificationFor,
  parseState,
  parseSubject,
  releasePullRequestBody,
  renderNotification,
  renderStatus,
  renderTitle,
} from './release-status.mjs';

const commit = (subject, body = '') => ({ hash: 'a'.repeat(40), subject, body });

test('parseSubject reads the type, scope, and breaking marker', () => {
  assert.deepEqual(parseSubject('fix(deps): bump x from 1 to 2 (#3)'), {
    type: 'fix',
    scope: 'deps',
    breaking: false,
    description: 'bump x from 1 to 2 (#3)',
  });
  assert.deepEqual(parseSubject('feat!: drop Node 22'), {
    type: 'feat',
    scope: null,
    breaking: true,
    description: 'drop Node 22',
  });
  assert.equal(parseSubject('Release v3.0.0 (#62)'), null);
  assert.equal(parseSubject('Bump the dev-dependencies group'), null);
});

test('bumpFor maps commit types to version bumps', () => {
  assert.equal(bumpFor(commit('feat: add &optional')), 'minor');
  assert.equal(bumpFor(commit('fix: append ignores the third argument')), 'patch');
  assert.equal(bumpFor(commit('fix(deps): bump runtime-lib from 1.0.0 to 1.0.1')), 'patch');
  assert.equal(bumpFor(commit('chore(deps-dev): bump vitest from 5.1.1 to 5.1.2')), null);
  assert.equal(bumpFor(commit('chore(deps): bump the github-actions group')), null);
  assert.equal(bumpFor(commit('docs: fix a typo')), null);
  assert.equal(bumpFor(commit('test: add cases')), null);
  assert.equal(bumpFor(commit('refactor!: rename the public API')), 'major');
  assert.equal(
    bumpFor(commit('fix: nth is zero-based', 'BREAKING CHANGE: nth now counts from 0')),
    'major',
  );
  assert.equal(bumpFor(commit('Release v3.0.0 (#62)')), null);
});

test('classify separates commits and picks the largest bump', () => {
  const result = classify([
    commit('chore(deps-dev): bump eslint'),
    commit('fix: one'),
    commit('feat: two'),
    commit('docs: three'),
  ]);

  assert.deepEqual(
    result.needed.map((entry) => [entry.subject, entry.bump]),
    [
      ['fix: one', 'patch'],
      ['feat: two', 'minor'],
    ],
  );
  assert.equal(result.other.length, 2);
  assert.equal(result.bump, 'minor');
  assert.equal(classify([commit('chore: tidy')]).bump, null);
  assert.equal(classify([]).bump, null);
});

test('nextVersion applies a bump', () => {
  assert.equal(nextVersion('3.0.2', 'patch'), '3.0.3');
  assert.equal(nextVersion('3.0.2', 'minor'), '3.1.0');
  assert.equal(nextVersion('3.0.2', 'major'), '4.0.0');
  assert.throws(() => nextVersion('3.0', 'patch'));
  assert.throws(() => nextVersion('3.0.2', 'none'));
});

const status = (overrides = {}) => ({
  tag: 'v3.0.2',
  version: '3.0.2',
  classification: classify([]),
  artifactChanged: false,
  releasePullRequest: null,
  ...overrides,
});

test('renderStatus stores its state in the body and parseState reads it back', () => {
  const body = renderStatus(
    status({
      classification: classify([commit('fix: one'), commit('chore: two')]),
      artifactChanged: true,
    }),
  );

  assert.deepEqual(parseState(body), {
    tag: 'v3.0.2',
    needed: 1,
    artifactChanged: true,
    releasePullRequest: null,
  });
  assert.ok(body.includes('**v3.0.3**（patch）'));
  assert.ok(body.includes('- fix: one (`aaaaaaa`) — patch'));
  assert.ok(body.includes('- chore: two (`aaaaaaa`)'));
  assert.equal(parseState('no marker here'), null);
  assert.equal(parseState(), null);
});

test('renderStatus says there is nothing to release when nothing changed', () => {
  const body = renderStatus(status());

  assert.ok(body.includes('リリースするものは、ありません。'));
  assert.equal(parseState(body).needed, 0);
});

test('renderStatus points to the release pull request', () => {
  const body = renderStatus(
    status({
      classification: classify([commit('chore(deps-dev): bump tsdown')]),
      artifactChanged: true,
      releasePullRequest: { number: 120 },
    }),
  );

  assert.ok(body.includes('#120'));
  assert.equal(parseState(body).releasePullRequest, 120);
});

test('notificationFor notifies only when something new is waiting', () => {
  const state = (overrides = {}) => ({
    tag: 'v3.0.2',
    needed: 0,
    artifactChanged: false,
    releasePullRequest: null,
    ...overrides,
  });

  assert.equal(notificationFor(null, state()), null);
  assert.equal(notificationFor(state(), state()), null);
  assert.equal(notificationFor(state(), state({ needed: 1 })), 'needed');
  assert.equal(notificationFor(state({ needed: 1 }), state({ needed: 2 })), null);
  assert.equal(notificationFor(null, state({ needed: 1 })), 'needed');
  assert.equal(
    notificationFor(state({ needed: 1 }), state({ needed: 1, artifactChanged: true })),
    'artifact-changed',
  );
  assert.equal(
    notificationFor(state(), state({ artifactChanged: true, releasePullRequest: 120 })),
    'release-pull-request',
  );
  assert.equal(
    notificationFor(
      state({ artifactChanged: true, releasePullRequest: 120 }),
      state({ artifactChanged: true, releasePullRequest: 120 }),
    ),
    null,
  );
  // A new release resets the state: what was waiting before no longer counts.
  assert.equal(
    notificationFor(state({ tag: 'v3.0.1', needed: 3 }), state({ needed: 1 })),
    'needed',
  );
  assert.equal(notificationFor(state({ tag: 'v3.0.1', needed: 3 }), state()), null);
});

test('renderNotification mentions the owner', () => {
  const text = renderNotification(
    'needed',
    status({ classification: classify([commit('fix: one')]) }),
    'octo',
  );

  assert.ok(text.startsWith('@octo '));
  assert.throws(() => renderNotification('unknown', status(), 'octo'));
});

const CHANGELOG = `# Changelog

## [Unreleased]

## [3.0.2] - 2026-11-29

### Changed

- Something.
`;

test('insertChangelogEntry adds a section after Unreleased', () => {
  const result = insertChangelogEntry(CHANGELOG, {
    version: '3.0.3',
    previousTag: 'v3.0.2',
    date: '2026-12-01',
    commits: [commit('chore(deps-dev): bump tsdown from 0.23.7 to 0.24.0 (#101)')],
    repository: 'octo/example',
  });

  assert.ok(
    result.startsWith(
      '# Changelog\n\n## [Unreleased]\n\n## [3.0.3] - 2026-12-01\n\n### Changed\n\n- **Dependency and tooling updates only',
    ),
  );
  assert.ok(result.includes('  - chore(deps-dev): bump tsdown from 0.23.7 to 0.24.0 (#101)\n'));
  assert.ok(result.includes('<!-- cspell:disable -->'));
  assert.ok(result.includes('<!-- cspell:enable -->\n\n## [3.0.2] - 2026-11-29\n'));
  assert.throws(() => insertChangelogEntry('# Changelog\n', { version: '1.0.1', commits: [] }));
});

test('insertChangelogEntry keeps the comparison links up to date', () => {
  const withLinks = `${CHANGELOG}\n[unreleased]: https://github.com/octo/example/compare/v3.0.2...HEAD\n[3.0.2]: https://github.com/octo/example/compare/v3.0.1...v3.0.2\n`;
  const result = insertChangelogEntry(withLinks, {
    version: '3.0.3',
    previousTag: 'v3.0.2',
    date: '2026-12-01',
    commits: [],
    repository: 'octo/example',
  });

  assert.ok(
    result.includes(
      '[unreleased]: https://github.com/octo/example/compare/v3.0.3...HEAD\n[3.0.3]: https://github.com/octo/example/compare/v3.0.2...v3.0.3\n[3.0.2]: ',
    ),
  );
});

test('hashDirectory changes with file contents and names, and is stable otherwise', () => {
  const make = (files) => {
    const directory = mkdtempSync(path.join(tmpdir(), 'release-status-'));
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
      writeFileSync(path.join(directory, name), content);
    }
    return directory;
  };

  const base = hashDirectory(make({ 'index.js': 'a', 'sub/x.js': 'b' }));
  assert.equal(hashDirectory(make({ 'sub/x.js': 'b', 'index.js': 'a' })), base);
  assert.notEqual(hashDirectory(make({ 'index.js': 'a!', 'sub/x.js': 'b' })), base);
  assert.notEqual(hashDirectory(make({ 'main.js': 'a', 'sub/x.js': 'b' })), base);
});

test('hashPublishedFiles covers every entry of files in package.json', () => {
  const make = (files) => {
    const directory = mkdtempSync(path.join(tmpdir(), 'release-status-'));
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(directory, name)), { recursive: true });
      writeFileSync(path.join(directory, name), content);
    }
    return directory;
  };
  const manifest = JSON.stringify({ files: ['dist/', 'lisp/'] });

  const base = hashPublishedFiles(
    make({ 'package.json': manifest, 'dist/index.js': 'a', 'lisp/x.lisp': 'b', 'README.md': 'c' }),
  );
  assert.equal(
    hashPublishedFiles(
      make({
        'package.json': manifest,
        'dist/index.js': 'a',
        'lisp/x.lisp': 'b',
        'README.md': 'd',
      }),
    ),
    base,
  );
  assert.notEqual(
    hashPublishedFiles(
      make({
        'package.json': manifest,
        'dist/index.js': 'a',
        'lisp/x.lisp': 'b!',
        'README.md': 'c',
      }),
    ),
    base,
  );
  assert.throws(() => hashPublishedFiles(make({ 'package.json': '{}' })));
});

test('renderTitle names the version the next release would get', () => {
  const title = (commits) =>
    renderTitle({ version: '3.0.2', classification: classify(commits.map((s) => commit(s))) });

  assert.equal(title([]), 'v3.0.3 のリリース');
  assert.equal(title(['chore(deps-dev): bump tsdown']), 'v3.0.3 のリリース');
  assert.equal(title(['fix(deps): bump x', 'chore: tidy']), 'v3.0.3 のリリース');
  assert.equal(title(['fix: append', 'feat: add &rest']), 'v3.1.0 のリリース');
  assert.equal(title(['feat!: drop Node 22']), 'v4.0.0 のリリース');
});

test('releasePullRequestBody links the tracking issue so that merging closes it', () => {
  const context = { version: '3.0.3', previousTag: 'v3.0.2', commits: [commit('chore: tidy')] };

  assert.ok(
    releasePullRequestBody({ ...context, issueNumber: 97 }).includes(
      '## Related issues / PRs\n\nCloses #97\n',
    ),
  );
  assert.ok(
    releasePullRequestBody({ ...context, issueNumber: null }).includes(
      '## Related issues / PRs\n\nNone\n',
    ),
  );
});

test('renderStatus tells how to link a hand-written release pull request', () => {
  const status = {
    tag: 'v3.0.2',
    version: '3.0.2',
    classification: classify([commit('fix: append ignores the third argument')]),
    artifactChanged: false,
    releasePullRequest: null,
  };

  assert.ok(renderStatus({ ...status, issueNumber: 97 }).includes('`Closes #97`'));
  assert.ok(!renderStatus(status).includes('Closes #'));
});
