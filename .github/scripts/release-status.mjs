// Tracks what is waiting to be released, and keeps a release pull request in
// step with it.
//
// Run by .github/workflows/release-status.yml on every push to main:
//
//   1. Lists the commits since the latest `v<version>` tag and sorts them into
//      "needs a release" (feat / fix, including fix(deps)) and "does not".
//   2. Builds the package at the latest tag and at HEAD, and compares the
//      published files, because a dev-dependency update (a bundler, a lint
//      rule that rewrites source) can change what is published even though
//      its commit says `chore`.
//   3. Works out the next version: the largest bump among the feat / fix
//      commits, or a patch when only the published files changed.
//   4. Keeps one release pull request for that version: opens it, updates it
//      on every later push, and closes it (opening another) when the next
//      version changes. Merging it publishes the release.
//   5. Writes the result to a single tracking issue, and comments on it (which
//      notifies the owner) when a release pull request is opened. The issue
//      exists only while there is something to release.
//
// Uses only Node.js built-ins. `--dry-run` prints what would be done.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const STATUS_LABEL = 'release-status';
export const STATE_MARKER = 'release-status-state';
export const RELEASE_BRANCH_PREFIX = 'release/v';

const BUMP_ORDER = ['patch', 'minor', 'major'];

/**
 * Parses a commit subject written as `<type>(<scope>)!: <description>`.
 * Returns null when the subject does not follow that form.
 */
export const parseSubject = (subject) => {
  const match =
    /^(?<type>[a-z]+)(?:\((?<scope>[^)]+)\))?(?<breaking>!)?: (?<description>.+)$/u.exec(subject);
  if (match === null) {
    return null;
  }

  const { type, scope, breaking, description } = match.groups;
  return { type, scope: scope ?? null, breaking: breaking === '!', description };
};

/**
 * Decides which version bump a commit calls for: 'major', 'minor', 'patch',
 * or null when the commit does not reach users.
 */
export const bumpFor = (commit) => {
  const parsed = parseSubject(commit.subject);
  if (parsed === null) {
    return null;
  }
  if (parsed.breaking || /^BREAKING[ -]CHANGE:/mu.test(commit.body ?? '')) {
    return 'major';
  }
  if (parsed.type === 'feat') {
    return 'minor';
  }
  if (parsed.type === 'fix') {
    return 'patch';
  }
  return null;
};

/**
 * Splits commits into those that need a release and those that do not, and
 * returns the largest bump among them (null when nothing needs a release).
 */
export const classify = (commits) => {
  const needed = [];
  const other = [];
  let bump = null;

  for (const commit of commits) {
    const commitBump = bumpFor(commit);
    if (commitBump === null) {
      other.push(commit);
      continue;
    }
    needed.push({ ...commit, bump: commitBump });
    if (bump === null || BUMP_ORDER.indexOf(commitBump) > BUMP_ORDER.indexOf(bump)) {
      bump = commitBump;
    }
  }

  return { needed, other, bump };
};

/** Returns the version after applying a 'major', 'minor', or 'patch' bump. */
export const nextVersion = (version, bump) => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (match === null) {
    throw new Error(`Unsupported version: ${version}`);
  }

  const [major, minor, patch] = match.slice(1).map(Number);
  switch (bump) {
    case 'major': {
      return `${major + 1}.0.0`;
    }
    case 'minor': {
      return `${major}.${minor + 1}.0`;
    }
    case 'patch': {
      return `${major}.${minor}.${patch + 1}`;
    }
    default: {
      throw new Error(`Unsupported bump: ${bump}`);
    }
  }
};

/** Reads the state stored in the tracking issue body. */
export const parseState = (body) => {
  const match = new RegExp(String.raw`<!-- ${STATE_MARKER}: (?<json>\{.*?\}) -->`, 'u').exec(
    body ?? '',
  );
  if (match === null) {
    return null;
  }
  try {
    return JSON.parse(match.groups.json);
  } catch {
    return null;
  }
};

/**
 * Returns the version the next release would get, or null when there is
 * nothing to release. A feat / fix decides the bump; a change in the published
 * files alone calls for a patch.
 */
export const releaseVersion = (version, classification, artifactChanged) => {
  const bump = classification.bump ?? (artifactChanged ? 'patch' : null);
  return bump === null ? null : nextVersion(version, bump);
};

/** Returns the branch a release pull request for a version lives on. */
export const releaseBranch = (version) => `${RELEASE_BRANCH_PREFIX}${version}`;

/**
 * Sorts the open release pull requests into the one for the wanted version
 * (kept and updated) and the ones for any other version (closed). With no
 * wanted version, every open release pull request is stale.
 */
export const planReleasePullRequests = (openPullRequests, version) => {
  const wanted = version === null ? null : releaseBranch(version);
  const releases = openPullRequests.filter((pullRequest) =>
    pullRequest.head.ref.startsWith(RELEASE_BRANCH_PREFIX),
  );

  return {
    current: releases.find((pullRequest) => pullRequest.head.ref === wanted) ?? null,
    stale: releases.filter((pullRequest) => pullRequest.head.ref !== wanted),
  };
};

/**
 * Decides whether the owner should be notified: when a release pull request
 * is opened (not each time it is updated), or when a release is waiting but
 * no pull request could be opened for it.
 */
export const notificationFor = (previous, current) => {
  if (current.releasePullRequest !== null) {
    return previous?.releasePullRequest === current.releasePullRequest
      ? null
      : 'release-pull-request';
  }
  const waitedBefore =
    previous !== null && previous.tag === current.tag && (previous.version ?? null) !== null;
  return waitedBefore && previous.releasePullRequest === null ? null : 'no-pull-request';
};

const commitLine = (commit) => `- ${commit.subject} (\`${commit.hash.slice(0, 7)}\`)`;

/** Renders the tracking issue title: the version the next release would get. */
export const renderTitle = (status) =>
  `v${releaseVersion(status.version, status.classification, status.artifactChanged)} のリリース`;

/** Renders the tracking issue body. Expects that there is something to release. */
export const renderStatus = (status) => {
  const { tag, version, classification, artifactChanged, releasePullRequest } = status;
  const { needed, other, bump } = classification;
  const next = releaseVersion(version, classification, artifactChanged);
  const state = {
    tag,
    version: next,
    needed: needed.length,
    artifactChanged,
    releasePullRequest: releasePullRequest?.number ?? null,
  };
  const lines = [
    `<!-- ${STATE_MARKER}: ${JSON.stringify(state)} -->`,
    '',
    'この Issue は、`main` に変更が入るたびに、自動で書き換えられます（`.github/workflows/release-status.yml`）。',
    '',
    `- 最新のリリース: \`${tag}\``,
    `- そのあとに \`main\` に入ったコミット: ${needed.length + other.length} 件`,
  ];

  lines.push(
    '',
    '## いまリリースすると',
    '',
    needed.length > 0
      ? `リリースが要る変更が ${needed.length} 件あります。次の版は **v${next}**（${bump}）です。`
      : `依存パッケージや道具の更新によって、公開されるファイルが \`${tag}\` から変わりました。次の版は **v${next}**（patch）です。`,
  );
  if (needed.length > 0 && artifactChanged && other.length > 0) {
    lines.push('リリースが要らない変更も、一緒に公開されます。');
  }
  lines.push(
    '',
    releasePullRequest === null
      ? `リリースのプルリクエストは、作られていません。\`${releaseBranch(next)}\` というブランチが、プルリクエストのないまま残っています。そのブランチを消すと、次に \`main\` に変更が入ったときに、作られます。`
      : `リリースのプルリクエスト: #${releasePullRequest.number}`,
  );
  if (releasePullRequest !== null) {
    lines.push(
      '`main` に変更が入るたびに、同じ内容に更新されます。次の版が変わったときは、閉じて、新しい版のものを作り直します。',
      '中身を確かめて、取り込むと、公開されます。',
    );
  }

  lines.push('', `## リリースが要る変更（${needed.length} 件）`, '');
  lines.push(
    ...(needed.length > 0
      ? needed.map((commit) => `${commitLine(commit)} — ${commit.bump}`)
      : ['ありません。']),
  );
  lines.push('', `## リリースが要らない変更（${other.length} 件）`, '');
  lines.push(...(other.length > 0 ? other.map((commit) => commitLine(commit)) : ['ありません。']));
  lines.push(
    '',
    '---',
    '',
    '`feat` と `fix`（`fix(deps)` を含む）を「リリースが要る変更」として数えます。くわしくは、`CONTRIBUTING.md` の「When to release」を見てください。',
    '',
  );

  return lines.join('\n');
};

/** Renders the comment that notifies the owner. */
export const renderNotification = (kind, status, owner) => {
  const mention = `@${owner}`;
  const next = releaseVersion(status.version, status.classification, status.artifactChanged);
  switch (kind) {
    case 'release-pull-request': {
      return `${mention} v${next} のリリースのプルリクエスト #${status.releasePullRequest.number} を作りました。中身を確かめて、取り込むと、公開されます。`;
    }
    case 'no-pull-request': {
      return `${mention} v${next} としてリリースできる変更がありますが、リリースのプルリクエストは作れませんでした。理由は、この Issue の本文を見てください。`;
    }
    default: {
      throw new Error(`Unsupported notification: ${kind}`);
    }
  }
};

const CHANGELOG_SECTIONS = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];

const isDependencyUpdate = (commit) =>
  (parseSubject(commit.subject)?.scope ?? '').startsWith('deps');

/** Wraps list items so that the spell checker skips package names. */
const unchecked = (items, indent = '') => [
  `${indent}<!-- cspell:disable -->`,
  '',
  ...items.map((item) => `${indent}- ${item}`),
  '',
  `${indent}<!-- cspell:enable -->`,
];

/**
 * Adds an entry to a section of a release's notes (`### Changed`, ...),
 * creating the section in the Keep a Changelog order when it is missing.
 */
const addToSection = (notes, section, entry) => {
  const heading = new RegExp(String.raw`^### ${section}[ \t]*$`, 'mu').exec(notes);
  if (heading === null) {
    const later = CHANGELOG_SECTIONS.slice(CHANGELOG_SECTIONS.indexOf(section) + 1);
    const following = new RegExp(String.raw`^### (?:${later.join('|')})[ \t]*$`, 'mu').exec(notes);
    const block = `### ${section}\n\n${entry}`;
    if (following === null) {
      return notes === '' ? block : `${notes}\n\n${block}`;
    }
    return `${notes.slice(0, following.index)}${block}\n\n${notes.slice(following.index)}`;
  }

  const rest = notes.slice(heading.index + heading[0].length);
  const next = /^### /mu.exec(rest);
  const end = next === null ? notes.length : heading.index + heading[0].length + next.index;
  return `${notes.slice(0, end).trimEnd()}\n${entry}${next === null ? '' : `\n\n${notes.slice(end)}`}`;
};

/**
 * Writes the notes of a release: what was recorded under `## [Unreleased]`,
 * plus what only the commits can tell.
 */
const releaseNotes = (unreleased, { previousTag, classification, artifactChanged }) => {
  const { needed, other } = classification;
  let notes = unreleased;

  // feat / fix that nobody recorded under Unreleased still have to be named.
  if (notes === '' && needed.length > 0) {
    const sectionOf = (commit) =>
      ({ feat: 'Added', fix: 'Fixed' })[parseSubject(commit.subject)?.type] ?? 'Changed';
    for (const section of ['Added', 'Changed', 'Fixed']) {
      const commits = needed.filter((commit) => sectionOf(commit) === section);
      if (commits.length > 0) {
        notes = addToSection(
          notes,
          section,
          unchecked(commits.map((commit) => commit.subject)).join('\n'),
        );
      }
    }
  }

  if (needed.length === 0) {
    // Nothing but the published files changed: every commit is a candidate.
    notes = addToSection(
      notes,
      'Changed',
      [
        '- **Dependency and tooling updates only; no intended behavior changes.**',
        `  The published files differ from ${previousTag} because of these changes:`,
        '',
        ...unchecked(
          other.map((commit) => commit.subject),
          '  ',
        ),
      ].join('\n'),
    );
  } else if (artifactChanged && other.some((commit) => isDependencyUpdate(commit))) {
    notes = addToSection(
      notes,
      'Changed',
      [
        '- **Dependency updates.** Built with these updates:',
        '',
        ...unchecked(
          other.filter((commit) => isDependencyUpdate(commit)).map((commit) => commit.subject),
          '  ',
        ),
      ].join('\n'),
    );
  }

  return notes;
};

/**
 * Moves what is under `## [Unreleased]` into a new release section, adds what
 * only the commits can tell, and keeps the comparison links at the bottom up
 * to date when the changelog has them.
 */
export const releaseChangelog = (changelog, context) => {
  const { version, previousTag, date, repository } = context;
  const heading = /^## \[Unreleased\][ \t]*$/imu.exec(changelog);
  if (heading === null) {
    throw new Error('CHANGELOG.md has no "## [Unreleased]" heading.');
  }

  const start = heading.index + heading[0].length;
  const following = /^(?:## |\[[^\]\n]+\]: )/mu.exec(changelog.slice(start));
  const end = following === null ? changelog.length : start + following.index;
  const notes = releaseNotes(changelog.slice(start, end).trim(), context);
  let result = `${changelog.slice(0, start)}\n\n## [${version}] - ${date}\n\n${notes}\n\n${changelog.slice(end)}`;

  const unreleasedLink = /^\[unreleased\]: (?<base>\S+)\/compare\/\S+\.\.\.HEAD$/imu.exec(result);
  if (unreleasedLink !== null) {
    const base = unreleasedLink.groups.base;
    result = result.replace(
      unreleasedLink[0],
      `[unreleased]: ${base}/compare/v${version}...HEAD\n[${version}]: ${base}/compare/${previousTag}...v${version}`,
    );
  } else if (/^\[\d+\.\d+\.\d+\]: /mu.test(result)) {
    throw new Error(`CHANGELOG.md has version links but no [unreleased] link for ${repository}.`);
  }

  return result;
};

/** Returns a hash of every file under a directory (names and contents). */
export const hashDirectory = (directory) => {
  const hash = createHash('sha256');
  const visit = (current) => {
    for (const name of readdirSync(current).toSorted()) {
      const file = path.join(current, name);
      if (statSync(file).isDirectory()) {
        visit(file);
      } else {
        hash.update(path.relative(directory, file));
        hash.update('\0');
        hash.update(readFileSync(file));
        hash.update('\0');
      }
    }
  };
  visit(directory);
  return hash.digest('hex');
};

/**
 * Returns a hash of everything a package publishes: the entries of `files`
 * in its `package.json` (directories and single files; no glob patterns).
 */
export const hashPublishedFiles = (directory) => {
  const { files } = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('package.json has no "files" list to compare.');
  }

  const hash = createHash('sha256');
  for (const entry of files.map((file) => file.replace(/\/+$/u, '')).toSorted()) {
    const target = path.join(directory, entry);
    hash.update(entry);
    hash.update('\0');
    hash.update(statSync(target).isDirectory() ? hashDirectory(target) : readFileSync(target));
    hash.update('\0');
  }
  return hash.digest('hex');
};

// ---------------------------------------------------------------------------
// Everything below talks to git, pnpm, or GitHub.

const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options,
  });

const git = (...args) => run('git', args).trim();

const latestTag = () => git('tag', '--list', 'v*', '--sort=-v:refname').split('\n', 1)[0] ?? '';

const commitsSince = (tag) => {
  const output = run('git', [
    'log',
    '--first-parent',
    '--format=%H%x1f%s%x1f%b%x1e',
    `${tag}..HEAD`,
  ]);
  return output
    .split('\u{1E}')
    .map((record) => record.trim())
    .filter((record) => record !== '')
    .map((record) => {
      const [hash, subject, body] = record.split('\u{1F}', 3);
      return { hash, subject, body: body ?? '' };
    });
};

/** Builds the package in a directory and returns the hash of what it publishes. */
const buildAndHash = (directory) => {
  run('pnpm', ['install', '--frozen-lockfile'], { cwd: directory, stdio: 'inherit' });
  run('pnpm', ['build'], { cwd: directory, stdio: 'inherit' });
  return hashPublishedFiles(directory);
};

const artifactChangedSince = (tag, workDirectory) => {
  const releasedDirectory = path.join(workDirectory, 'released');
  if (!existsSync(releasedDirectory)) {
    git('worktree', 'add', '--detach', releasedDirectory, tag);
  }
  const released = buildAndHash(releasedDirectory);
  const current = buildAndHash(process.cwd());
  console.log(`Published files at ${tag}: ${released}`);
  console.log(`Published files at HEAD: ${current}`);
  return released !== current;
};

const createGitHubClient = (token, repository) => {
  const request = async (method, url, body) => {
    const response = await fetch(
      url.startsWith('https://') ? url : `https://api.github.com${url}`,
      {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'release-status',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    const text = await response.text();
    const data = text === '' ? null : JSON.parse(text);
    return { ok: response.ok, status: response.status, data };
  };
  const expectOk = (result, what) => {
    if (!result.ok) {
      throw new Error(`${what} failed with ${result.status}: ${JSON.stringify(result.data)}`);
    }
    return result.data;
  };
  const repo = `/repos/${repository}`;

  return {
    async ensureLabel() {
      const result = await request('POST', `${repo}/labels`, {
        name: STATUS_LABEL,
        color: '0e8a16',
        description: 'Tracks what is waiting to be released (updated automatically)',
      });
      if (!result.ok && result.status !== 422) {
        expectOk(result, 'Creating the label');
      }
    },
    async findStatusIssue() {
      const issues = expectOk(
        await request('GET', `${repo}/issues?labels=${STATUS_LABEL}&state=open&per_page=10`),
        'Listing issues',
      );
      return issues.find((issue) => issue.pull_request === undefined) ?? null;
    },
    async createIssue(title, body) {
      return expectOk(
        await request('POST', `${repo}/issues`, { title, body, labels: [STATUS_LABEL] }),
        'Creating the issue',
      );
    },
    async closeIssue(number) {
      return expectOk(
        await request('PATCH', `${repo}/issues/${number}`, {
          state: 'closed',
          state_reason: 'not_planned',
        }),
        'Closing the issue',
      );
    },
    async updateIssue(number, title, body) {
      return expectOk(
        await request('PATCH', `${repo}/issues/${number}`, { title, body }),
        'Updating the issue',
      );
    },
    async comment(number, body) {
      return expectOk(
        await request('POST', `${repo}/issues/${number}/comments`, { body }),
        'Commenting on the issue',
      );
    },
    async pinIssue(nodeId) {
      // Pinning is a convenience; a failure must not fail the run.
      await request('POST', '/graphql', {
        query: 'mutation ($id: ID!) { pinIssue(input: { issueId: $id }) { issue { id } } }',
        variables: { id: nodeId },
      });
    },
    async unpinClosedStatusIssues() {
      // A released version's issue is closed by its release pull request.
      // Unpinning is a convenience; a failure must not fail the run.
      const result = await request(
        'GET',
        `${repo}/issues?labels=${STATUS_LABEL}&state=closed&per_page=5`,
      );
      if (!result.ok) {
        return;
      }
      for (const issue of result.data.filter((item) => item.pull_request === undefined)) {
        await request('POST', '/graphql', {
          query: 'mutation ($id: ID!) { unpinIssue(input: { issueId: $id }) { issue { id } } }',
          variables: { id: issue.node_id },
        });
      }
    },
    async listOpenPullRequests(base) {
      const pulls = expectOk(
        await request(
          'GET',
          `${repo}/pulls?state=open&base=${encodeURIComponent(base)}&per_page=100`,
        ),
        'Listing pull requests',
      );
      // A branch of the same name in a fork is not ours to manage.
      return pulls.filter((pull) => pull.head.repo?.full_name === repository);
    },
    async updatePullRequest(number, title, body) {
      return expectOk(
        await request('PATCH', `${repo}/pulls/${number}`, { title, body }),
        'Updating the pull request',
      );
    },
    async closePullRequest(number) {
      return expectOk(
        await request('PATCH', `${repo}/pulls/${number}`, { state: 'closed' }),
        'Closing the pull request',
      );
    },
    async createPullRequest(title, head, base, body) {
      return expectOk(
        await request('POST', `${repo}/pulls`, { title, head, base, body }),
        'Creating the pull request',
      );
    },
    async dispatchWorkflow(file, ref) {
      const result = await request('POST', `${repo}/actions/workflows/${file}/dispatches`, { ref });
      if (!result.ok) {
        console.warn(`Could not start ${file} on ${ref}: ${result.status}`);
      }
    },
  };
};

const remoteBranchExists = (branch) => git('ls-remote', '--heads', 'origin', branch) !== '';

/**
 * Renders the release pull request body. `Closes #<issue>` links the pull
 * request to the tracking issue (shown under "Development"), and closes the
 * issue when the release is merged.
 */
export const releasePullRequestBody = ({
  version,
  previousTag,
  classification,
  artifactChanged,
  issueNumber,
}) => {
  const { needed, other } = classification;
  const types = new Set(needed.map((commit) => parseSubject(commit.subject)?.type));
  const breaking = needed.filter((commit) => commit.bump === 'major');
  const box = (checked) => (checked ? '[x]' : '[ ]');

  return [
    '## Summary',
    '',
    `v${version} をリリースします。このプルリクエストは、自動で作られました（\`.github/workflows/release-status.yml\`）。`,
    '`main` に変更が入るたびに、同じ内容に更新されます。次の版が変わったときは、閉じられて、新しい版のものが作られます。',
    '',
    needed.length > 0
      ? `\`${previousTag}\` のあとに、リリースが要る変更が ${needed.length} 件入りました。`
      : `\`${previousTag}\` のあとに入った変更は、どれも「リリースが要らない変更」ですが、公開されるファイルが変わっていたため、パッチのリリースとします。`,
    '',
    `### リリースが要る変更（${needed.length} 件）`,
    '',
    ...(needed.length > 0
      ? needed.map((commit) => `- ${commit.subject} — ${commit.bump}`)
      : ['ありません。']),
    '',
    `### リリースが要らない変更（${other.length} 件）`,
    '',
    ...(other.length > 0 ? other.map((commit) => `- ${commit.subject}`) : ['ありません。']),
    '',
    needed.length > 0 && !artifactChanged
      ? '公開されるファイルは、ビルドした結果では変わっていません。'
      : '公開されるファイルは、ビルドした結果でも変わっています。',
    'このプルリクエストを取り込むと、`Release` の処理が、npm への公開、タグ付け、GitHub Release の作成を行います。',
    '',
    '## Type of change',
    '',
    `- ${box(types.has('feat'))} feat: New feature`,
    `- ${box(types.has('fix'))} fix: Bug fix`,
    '- [ ] refactor: Code change that neither fixes a bug nor adds a feature',
    '- [ ] docs: Documentation only',
    '- [ ] test: Adding or refactoring tests',
    `- ${box(needed.length === 0)} chore: Build / tooling / dependency updates`,
    '',
    '## Breaking change',
    '',
    ...(breaking.length > 0 ? breaking.map((commit) => `- ${commit.subject}`) : ['None']),
    '',
    '## Test plan',
    '',
    '検査（CI と CodeQL）は、このプルリクエストのブランチに対して、別に起動してあります。結果を確かめてから、取り込んでください。',
    '`CHANGELOG.md` の新しい版の欄も、確かめてください。',
    '',
    '## Related issues / PRs',
    '',
    issueNumber === null || issueNumber === undefined ? 'None' : `Closes #${issueNumber}`,
    '',
  ].join('\n');
};

/** Closes the release pull requests that are for a version no longer wanted. */
const closeStalePullRequests = async (github, stale, version, dryRun) => {
  for (const pullRequest of stale) {
    const reason =
      version === null
        ? 'リリースするものがなくなったため、閉じます。'
        : `次の版が v${version} に変わったため、閉じます。v${version} のリリースのプルリクエストを、新しく作ります。`;
    if (dryRun) {
      console.log(`[dry-run] Would close #${pullRequest.number} (${pullRequest.head.ref})`);
      continue;
    }
    await github.comment(pullRequest.number, reason);
    await github.closePullRequest(pullRequest.number);
    try {
      git('push', 'origin', '--delete', pullRequest.head.ref);
    } catch {
      console.warn(`Could not delete ${pullRequest.head.ref}.`);
    }
    console.log(`Closed stale release pull request #${pullRequest.number}`);
  }
};

/**
 * Keeps one release pull request in step with what is waiting:
 * closes the ones for another version, then updates the one for the wanted
 * version, or opens it. Returns that pull request, or null when there is none.
 */
const syncReleasePullRequest = async (github, context) => {
  const {
    version,
    previousTag,
    classification,
    artifactChanged,
    repository,
    defaultBranch,
    commitMessage,
    pullRequestTitle,
    issueNumber,
    dryRun,
  } = context;

  const open = github === null ? [] : await github.listOpenPullRequests(defaultBranch);
  const { current, stale } = planReleasePullRequests(open, version);
  await closeStalePullRequests(github, stale, version, dryRun);
  if (version === null) {
    return null;
  }

  const branch = releaseBranch(version);
  if (current === null && remoteBranchExists(branch)) {
    console.log(`Branch ${branch} already exists without an open pull request; leaving it alone.`);
    return null;
  }

  const packagePath = path.join(process.cwd(), 'package.json');
  const packageText = readFileSync(packagePath, 'utf8');
  const currentVersion = JSON.parse(packageText).version;
  const versionField = `"version": "${currentVersion}"`;
  if (!packageText.includes(versionField)) {
    throw new Error('Could not find the version field in package.json.');
  }
  const changelogPath = path.join(process.cwd(), 'CHANGELOG.md');
  const changelogText = readFileSync(changelogPath, 'utf8');
  const changelog = releaseChangelog(changelogText, {
    version,
    previousTag,
    date: new Date().toISOString().slice(0, 10),
    classification,
    artifactChanged,
    repository,
  });
  const title = pullRequestTitle.replaceAll('{version}', version);
  const body = releasePullRequestBody({
    version,
    previousTag,
    classification,
    artifactChanged,
    issueNumber,
  });

  if (dryRun) {
    console.log(
      current === null
        ? `[dry-run] Would open ${branch} with package.json ${currentVersion} -> ${version}`
        : `[dry-run] Would update #${current.number} (${branch}) to package.json ${version}`,
    );
    console.log(changelog.slice(0, changelog.indexOf(`## [${currentVersion}]`)));
    console.log(`[dry-run] Pull request title: ${title}`);
    console.log(`[dry-run] Pull request body:\n\n${body}`);
    return current ?? { number: 0 };
  }

  // The release commit is built from main's tree, without switching branches.
  writeFileSync(packagePath, packageText.replace(versionField, `"version": "${version}"`));
  writeFileSync(changelogPath, changelog);
  run('pnpm', ['exec', 'prettier', '--write', 'CHANGELOG.md', 'package.json'], {
    stdio: 'inherit',
  });
  git('config', 'user.name', 'github-actions[bot]');
  git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
  git('add', 'package.json', 'CHANGELOG.md');
  const tree = git('write-tree');
  const head = git('rev-parse', 'HEAD');
  const message = commitMessage.replaceAll('{version}', version);
  git('restore', '--staged', '--worktree', 'package.json', 'CHANGELOG.md');

  if (current === null) {
    const commit = git('commit-tree', tree, '-p', head, '-m', message);
    git('push', 'origin', `${commit}:refs/heads/${branch}`);
    const pullRequest = await github.createPullRequest(title, branch, defaultBranch, body);
    // Pull requests opened with the workflow token do not start other
    // workflows, so the checks are started explicitly.
    await github.dispatchWorkflow('ci.yml', branch);
    await github.dispatchWorkflow('codeql.yml', branch);
    console.log(`Opened release pull request #${pullRequest.number}`);
    return pullRequest;
  }

  git('fetch', 'origin', branch);
  const branchHead = git('rev-parse', 'FETCH_HEAD');
  if (git('rev-parse', `${branchHead}^{tree}`) === tree) {
    console.log(`Release pull request #${current.number} is already up to date.`);
  } else {
    // Force-pushing is not allowed, so the branch moves forward with a commit
    // that has both the branch and main as parents. Squash-merging the pull
    // request leaves a single commit on main.
    const commit = git('commit-tree', tree, '-p', branchHead, '-p', head, '-m', message);
    git('push', 'origin', `${commit}:refs/heads/${branch}`);
    await github.dispatchWorkflow('ci.yml', branch);
    await github.dispatchWorkflow('codeql.yml', branch);
    console.log(`Updated release pull request #${current.number}`);
  }
  await github.updatePullRequest(current.number, title, body);
  return current;
};

/** Closes the tracking issue when there is nothing to release. */
const closeTrackingIssue = async (github, issue, dryRun) => {
  console.log('Nothing to release.');
  if (dryRun) {
    if (issue !== null) {
      console.log(`[dry-run] Would close tracking issue #${issue.number}`);
    }
    return;
  }
  if (issue !== null) {
    await github.comment(
      issue.number,
      'リリースするものがないため、閉じます。リリースするものができたら、新しい Issue とプルリクエストを一緒に作ります。',
    );
    await github.closeIssue(issue.number);
    console.log(`Closed tracking issue #${issue.number}`);
  }
  await github.unpinClosedStatusIssues();
};

const main = async () => {
  const dryRun = process.argv.includes('--dry-run');
  const repository = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (repository === undefined || repository === '') {
    throw new Error('GITHUB_REPOSITORY is required.');
  }
  if (!dryRun && (token === undefined || token === '')) {
    throw new Error('GITHUB_TOKEN is required.');
  }

  const owner = repository.split('/', 1)[0];
  const tag = latestTag();
  if (tag === '') {
    console.log('No release tag yet; nothing to compare against.');
    return;
  }

  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  if (`v${version}` !== tag) {
    console.log(
      `package.json is at ${version} but the latest tag is ${tag}: a release is in progress.`,
    );
    return;
  }

  const commits = commitsSince(tag);
  const classification = classify(commits);
  const artifactChanged =
    commits.length > 0 &&
    artifactChangedSince(tag, process.env.RUNNER_TEMP ?? path.join(process.cwd(), '..'));
  console.log(
    `${tag}: ${commits.length} commits, ${classification.needed.length} need a release, published files ${artifactChanged ? 'changed' : 'unchanged'}`,
  );

  const github =
    dryRun && (token === undefined || token === '') ? null : createGitHubClient(token, repository);
  const next = releaseVersion(version, classification, artifactChanged);
  const issue = github === null ? null : await github.findStatusIssue();
  let number = issue?.number ?? null;
  // The tracking issue comes first, so that the release pull request can link
  // to it.
  if (next !== null && issue === null && !dryRun) {
    const initial = { tag, version, classification, artifactChanged, releasePullRequest: null };
    await github.ensureLabel();
    const created = await github.createIssue(renderTitle(initial), renderStatus(initial));
    number = created.number;
    await github.unpinClosedStatusIssues();
    await github.pinIssue(created.node_id);
    console.log(`Created tracking issue #${number}`);
  }

  const releasePullRequest = await syncReleasePullRequest(github, {
    version: next,
    previousTag: tag,
    classification,
    artifactChanged,
    repository,
    defaultBranch: process.env.DEFAULT_BRANCH ?? 'main',
    commitMessage: process.env.RELEASE_COMMIT_MESSAGE ?? 'release: v{version}',
    pullRequestTitle: process.env.RELEASE_PULL_REQUEST_TITLE ?? 'release: v{version}',
    issueNumber: number,
    dryRun,
  });

  if (next === null) {
    await closeTrackingIssue(github, issue, dryRun);
    return;
  }

  const status = { tag, version, classification, artifactChanged, releasePullRequest };
  const title = renderTitle(status);
  const body = renderStatus(status);
  if (dryRun) {
    console.log(`[dry-run] Tracking issue title: ${title}`);
    console.log('[dry-run] Tracking issue body:\n');
    console.log(body);
    return;
  }

  const previous = parseState(issue?.body);
  const current = parseState(body);
  await github.updateIssue(number, title, body);
  console.log(`Updated tracking issue #${number}`);

  const notification = notificationFor(previous, current);
  if (notification !== null) {
    await github.comment(number, renderNotification(notification, status, owner));
    console.log(`Notified: ${notification}`);
  }
};

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
