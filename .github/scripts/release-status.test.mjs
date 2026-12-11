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
  nextVersion,
  notificationFor,
  parseState,
  parseSubject,
  planReleasePullRequests,
  releaseBranch,
  releaseChangelog,
  releasePullRequestBody,
  releaseVersion,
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

test('releaseVersion follows the largest bump, or a patch for changed files', () => {
  const version = (subjects, artifactChanged) =>
    releaseVersion('3.0.2', classify(subjects.map((subject) => commit(subject))), artifactChanged);

  assert.equal(version([], false), null);
  assert.equal(version(['chore: tidy'], false), null);
  assert.equal(version(['chore(deps-dev): bump tsdown'], true), '3.0.3');
  assert.equal(version(['fix: one'], false), '3.0.3');
  assert.equal(version(['fix: one', 'feat: two'], true), '3.1.0');
  assert.equal(version(['feat!: three'], false), '4.0.0');
});

test('planReleasePullRequests keeps the wanted version and marks the rest stale', () => {
  const pull = (number, ref) => ({ number, head: { ref } });
  const open = [pull(1, 'release/v3.0.3'), pull(2, 'feat/rem'), pull(3, 'release/v3.1.0')];
  const numbers = (plan) => [plan.current?.number ?? null, plan.stale.map((entry) => entry.number)];

  assert.deepEqual(numbers(planReleasePullRequests(open, '3.1.0')), [3, [1]]);
  assert.deepEqual(numbers(planReleasePullRequests(open, '4.0.0')), [null, [1, 3]]);
  assert.deepEqual(numbers(planReleasePullRequests(open, null)), [null, [1, 3]]);
  assert.deepEqual(numbers(planReleasePullRequests([pull(2, 'feat/rem')], '3.0.3')), [null, []]);
  assert.equal(releaseBranch('3.1.0'), 'release/v3.1.0');
});

test('renderStatus stores its state in the body and parseState reads it back', () => {
  const body = renderStatus(
    status({
      classification: classify([commit('fix: one'), commit('chore: two')]),
      artifactChanged: true,
      releasePullRequest: { number: 120 },
    }),
  );

  assert.deepEqual(parseState(body), {
    tag: 'v3.0.2',
    version: '3.0.3',
    needed: 1,
    artifactChanged: true,
    releasePullRequest: 120,
  });
  assert.ok(body.includes('**v3.0.3**（patch）'));
  assert.ok(body.includes('リリースのプルリクエスト: #120'));
  assert.ok(body.includes('- fix: one (`aaaaaaa`) — patch'));
  assert.ok(body.includes('- chore: two (`aaaaaaa`)'));
  assert.equal(parseState('no marker here'), null);
  assert.equal(parseState(), null);
});

test('renderStatus says there is nothing to release when nothing changed', () => {
  const body = renderStatus(status());

  assert.ok(body.includes('リリースするものは、ありません。'));
  assert.equal(parseState(body).version, null);
});

test('renderStatus explains a release without a pull request', () => {
  const body = renderStatus(
    status({ classification: classify([commit('feat: two')]), releasePullRequest: null }),
  );

  assert.ok(body.includes('**v3.1.0**（minor）'));
  assert.ok(body.includes('`release/v3.1.0` というブランチ'));
});

test('notificationFor notifies when a release pull request is opened, not updated', () => {
  const state = (overrides = {}) => ({
    tag: 'v3.0.2',
    version: null,
    needed: 0,
    artifactChanged: false,
    releasePullRequest: null,
    ...overrides,
  });
  const patch = state({ version: '3.0.3', artifactChanged: true, releasePullRequest: 120 });
  const minor = state({ version: '3.1.0', needed: 1, releasePullRequest: 121 });

  assert.equal(notificationFor(null, state()), null);
  assert.equal(notificationFor(state(), state()), null);
  assert.equal(notificationFor(state(), patch), 'release-pull-request');
  assert.equal(notificationFor(null, patch), 'release-pull-request');
  assert.equal(notificationFor(patch, patch), null);
  assert.equal(notificationFor(patch, { ...patch, needed: 1 }), null);
  // The next version changed: the old pull request was closed, a new one opened.
  assert.equal(notificationFor(patch, minor), 'release-pull-request');
  assert.equal(notificationFor(minor, state()), null);

  const blocked = state({ version: '3.1.0', needed: 1 });
  assert.equal(notificationFor(state(), blocked), 'no-pull-request');
  assert.equal(notificationFor(blocked, blocked), null);
  assert.equal(notificationFor(patch, blocked), 'no-pull-request');
  // A state written before `version` was stored counts as nothing waiting.
  assert.equal(
    notificationFor({ tag: 'v3.0.2', needed: 1, releasePullRequest: null }, blocked),
    'no-pull-request',
  );
});

test('renderNotification mentions the owner', () => {
  const text = renderNotification(
    'release-pull-request',
    status({ classification: classify([commit('fix: one')]), releasePullRequest: { number: 7 } }),
    'octo',
  );

  assert.ok(text.startsWith('@octo v3.0.3 '));
  assert.ok(text.includes('#7'));
  assert.ok(
    renderNotification(
      'no-pull-request',
      status({ classification: classify([commit('feat: two')]) }),
      'octo',
    ).startsWith('@octo v3.1.0 '),
  );
  assert.throws(() => renderNotification('unknown', status(), 'octo'));
});

const changelog = (unreleased = '') => `# Changelog

## [Unreleased]
${unreleased === '' ? '' : `\n${unreleased}\n`}
## [3.0.2] - 2026-11-29

### Changed

- Something.
`;

const release = (text, subjects, overrides = {}) =>
  releaseChangelog(text, {
    version: '3.0.3',
    previousTag: 'v3.0.2',
    date: '2026-12-01',
    classification: classify(subjects.map((subject) => commit(subject))),
    artifactChanged: true,
    repository: 'octo/example',
    ...overrides,
  });

test('releaseChangelog lists the commits when only the published files changed', () => {
  const result = release(changelog(), [
    'chore(deps-dev): bump tsdown from 0.23.7 to 0.24.0 (#101)',
  ]);

  assert.ok(
    result.startsWith(
      '# Changelog\n\n## [Unreleased]\n\n## [3.0.3] - 2026-12-01\n\n### Changed\n\n- **Dependency and tooling updates only',
    ),
  );
  assert.ok(result.includes('  - chore(deps-dev): bump tsdown from 0.23.7 to 0.24.0 (#101)\n'));
  assert.ok(result.includes('  <!-- cspell:enable -->\n\n## [3.0.2] - 2026-11-29\n'));
  assert.throws(() => release('# Changelog\n', []));
});

test('releaseChangelog moves what is under Unreleased into the release', () => {
  const unreleased = '### Added\n\n- `rem`.\n\n### Fixed\n\n- `append` takes any number of lists.';
  const result = release(changelog(unreleased), ['feat: add rem', 'fix: append', 'docs: typo'], {
    version: '3.1.0',
    artifactChanged: true,
  });

  assert.ok(
    result.startsWith(
      '# Changelog\n\n## [Unreleased]\n\n## [3.1.0] - 2026-12-01\n\n### Added\n\n- `rem`.\n\n### Fixed\n\n- `append` takes any number of lists.\n\n## [3.0.2] - 2026-11-29\n',
    ),
  );
});

test('releaseChangelog adds the dependency updates under Changed', () => {
  const unreleased = '### Added\n\n- `rem`.\n\n### Fixed\n\n- `append`.';
  const result = release(
    changelog(unreleased),
    ['feat: add rem', 'chore(deps-dev): bump tsdown (#101)', 'ci: tidy'],
    { version: '3.1.0' },
  );

  assert.ok(
    result.includes(
      '### Added\n\n- `rem`.\n\n### Changed\n\n- **Dependency updates.** Built with these updates:\n\n  <!-- cspell:disable -->\n\n  - chore(deps-dev): bump tsdown (#101)\n\n  <!-- cspell:enable -->\n\n### Fixed\n\n- `append`.\n\n## [3.0.2]',
    ),
  );
  assert.ok(!result.includes('ci: tidy'));
  // Without a change in the published files, the updates are not mentioned.
  assert.ok(
    !release(changelog(unreleased), ['feat: add rem', 'chore(deps-dev): bump tsdown'], {
      artifactChanged: false,
    }).includes('Dependency updates'),
  );
  // An existing Changed section gets the entry appended.
  assert.ok(
    release(changelog('### Changed\n\n- Docs.\n\n### Fixed\n\n- `append`.'), [
      'fix: append',
      'chore(deps): bump x',
    ]).includes('### Changed\n\n- Docs.\n- **Dependency updates.**'),
  );
});

test('releaseChangelog falls back to the commit subjects when Unreleased is empty', () => {
  const result = release(changelog(), ['feat: add rem', 'fix: append', 'refactor!: rename'], {
    version: '4.0.0',
    artifactChanged: false,
  });

  assert.ok(
    result.includes(
      '## [4.0.0] - 2026-12-01\n\n### Added\n\n<!-- cspell:disable -->\n\n- feat: add rem\n\n<!-- cspell:enable -->\n\n### Changed\n\n<!-- cspell:disable -->\n\n- refactor!: rename\n\n<!-- cspell:enable -->\n\n### Fixed\n\n<!-- cspell:disable -->\n\n- fix: append\n\n<!-- cspell:enable -->\n\n## [3.0.2]',
    ),
  );
});

test('releaseChangelog keeps the comparison links up to date', () => {
  const withLinks = `${changelog()}\n[unreleased]: https://github.com/octo/example/compare/v3.0.2...HEAD\n[3.0.2]: https://github.com/octo/example/compare/v3.0.1...v3.0.2\n`;
  const result = release(withLinks, ['fix: one']);

  assert.ok(
    result.includes(
      '[unreleased]: https://github.com/octo/example/compare/v3.0.3...HEAD\n[3.0.3]: https://github.com/octo/example/compare/v3.0.2...v3.0.3\n[3.0.2]: ',
    ),
  );
  assert.ok(result.includes('<!-- cspell:enable -->\n\n## [3.0.2] - 2026-11-29'));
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
  const title = (subjects, artifactChanged = false) =>
    renderTitle({
      version: '3.0.2',
      classification: classify(subjects.map((subject) => commit(subject))),
      artifactChanged,
    });

  assert.equal(title([]), 'v3.0.3 のリリース');
  assert.equal(title(['chore(deps-dev): bump tsdown'], true), 'v3.0.3 のリリース');
  assert.equal(title(['fix(deps): bump x', 'chore: tidy']), 'v3.0.3 のリリース');
  assert.equal(title(['fix: append', 'feat: add &rest']), 'v3.1.0 のリリース');
  assert.equal(title(['feat!: drop Node 22']), 'v4.0.0 のリリース');
});

test('releasePullRequestBody links the tracking issue so that merging closes it', () => {
  const context = {
    version: '3.0.3',
    previousTag: 'v3.0.2',
    classification: classify([commit('chore: tidy')]),
    artifactChanged: true,
  };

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

test('releasePullRequestBody describes what the release contains', () => {
  const chore = releasePullRequestBody({
    version: '3.0.3',
    previousTag: 'v3.0.2',
    classification: classify([commit('chore(deps-dev): bump tsdown')]),
    artifactChanged: true,
    issueNumber: 97,
  });
  assert.ok(chore.includes('- [x] chore: Build / tooling / dependency updates'));
  assert.ok(chore.includes('- [ ] feat: New feature'));
  assert.ok(chore.includes('## Breaking change\n\nNone\n'));

  const major = releasePullRequestBody({
    version: '4.0.0',
    previousTag: 'v3.0.2',
    classification: classify([commit('feat!: drop Node 22'), commit('fix: one')]),
    artifactChanged: false,
    issueNumber: 97,
  });
  assert.ok(major.includes('- [x] feat: New feature'));
  assert.ok(major.includes('- [x] fix: Bug fix'));
  assert.ok(major.includes('- [ ] chore: Build / tooling / dependency updates'));
  assert.ok(major.includes('- feat!: drop Node 22 — major'));
  assert.ok(major.includes('## Breaking change\n\n- feat!: drop Node 22\n'));
});
