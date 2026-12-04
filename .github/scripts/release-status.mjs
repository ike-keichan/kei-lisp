// Tracks what is waiting to be released, and opens a release pull request when
// only dependency or tooling changes altered the published files.
//
// Run by .github/workflows/release-status.yml on every push to main:
//
//   1. Lists the commits since the latest `v<version>` tag and sorts them into
//      "needs a release" (feat / fix, including fix(deps)) and "does not".
//   2. Builds the package at the latest tag and at HEAD, and compares the
//      published files, because a dev-dependency update (a bundler, a lint
//      rule that rewrites source) can change what is published even though
//      its commit says `chore`.
//   3. Writes the result to a single tracking issue, and comments on it (which
//      notifies the owner) when a release becomes worth considering.
//   4. If the published files changed and no feat / fix is waiting, opens a
//      patch-release pull request. Merging it publishes the release.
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
 * Decides whether the owner should be notified: only when something new is
 * waiting, not on every push.
 */
export const notificationFor = (previous, current) => {
  const sameRelease = previous !== null && previous.tag === current.tag;
  const previousNeeded = sameRelease ? previous.needed : 0;
  const previousArtifactChanged = sameRelease ? previous.artifactChanged : false;

  if (
    current.releasePullRequest !== null &&
    (!sameRelease || previous.releasePullRequest === null)
  ) {
    return 'release-pull-request';
  }
  if (current.needed > 0 && previousNeeded === 0) {
    return 'needed';
  }
  if (current.artifactChanged && !previousArtifactChanged && current.needed > 0) {
    return 'artifact-changed';
  }
  return null;
};

const commitLine = (commit) => `- ${commit.subject} (\`${commit.hash.slice(0, 7)}\`)`;

/**
 * Renders the tracking issue title: the version the next release would get.
 * With nothing that needs a release yet, that is the next patch version.
 */
export const renderTitle = (status) =>
  `v${nextVersion(status.version, status.classification.bump ?? 'patch')} のリリース`;

/** Renders the tracking issue body. */
export const renderStatus = (status) => {
  const { tag, version, classification, artifactChanged, releasePullRequest } = status;
  const issueNumber = status.issueNumber ?? null;
  const { needed, other, bump } = classification;
  const state = {
    tag,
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

  lines.push('', '## いまリリースすると');
  if (needed.length > 0) {
    lines.push(
      '',
      `リリースが要る変更が ${needed.length} 件あります。次の版の目安は **v${nextVersion(version, bump)}**（${bump}）です。`,
      'リリースするときは、`CHANGELOG.md` の `Unreleased` の内容を新しい版の欄に移し、`package.json` のバージョンを上げたプルリクエストを取り込みます。',
    );
    if (issueNumber !== null) {
      lines.push(
        `そのプルリクエストの本文に \`Closes #${issueNumber}\` と書くと、この Issue につながり、取り込んだときに閉じられます。`,
      );
    }
    if (artifactChanged) {
      lines.push(
        '',
        '依存パッケージや道具の更新によって、公開されるファイルも変わっています。この分も、一緒に公開されます。',
      );
    }
  } else if (releasePullRequest !== null) {
    lines.push(
      '',
      `依存パッケージや道具の更新によって、公開されるファイルが \`${tag}\` から変わりました。`,
      `パッチのリリースのプルリクエストを作ってあります: #${releasePullRequest.number}`,
      '取り込むと、公開されます。',
    );
  } else if (artifactChanged) {
    lines.push(
      '',
      `公開されるファイルが \`${tag}\` から変わっています。リリースのプルリクエストは、作られていません（同じ名前のブランチが残っている、などの理由）。`,
    );
  } else {
    lines.push(
      '',
      'リリースするものは、ありません。公開されるファイルは、最新のリリースと同じです。',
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
  switch (kind) {
    case 'release-pull-request': {
      return `${mention} 依存パッケージや道具の更新で、公開されるファイルが変わりました。パッチのリリースのプルリクエスト #${status.releasePullRequest.number} を作りました。取り込むと、公開されます。`;
    }
    case 'needed': {
      return `${mention} リリースが要る変更が、\`main\` に入りました（${status.classification.needed.length} 件）。リリースできる状態です。内容は、この Issue の本文を見てください。`;
    }
    case 'artifact-changed': {
      return `${mention} 依存パッケージや道具の更新で、公開されるファイルが変わりました。リリースを待っている変更があるので、プルリクエストは自動では作っていません。あわせて、リリースを検討してください。`;
    }
    default: {
      throw new Error(`Unsupported notification: ${kind}`);
    }
  }
};

/**
 * Inserts a release section right after `## [Unreleased]`, and keeps the
 * comparison links at the bottom up to date when the changelog has them.
 */
export const insertChangelogEntry = (
  changelog,
  { version, previousTag, date, commits, repository },
) => {
  const heading = /^## \[Unreleased\][ \t]*$/imu.exec(changelog);
  if (heading === null) {
    throw new Error('CHANGELOG.md has no "## [Unreleased]" heading.');
  }

  const section = [
    `## [${version}] - ${date}`,
    '',
    '### Changed',
    '',
    '- **Dependency and tooling updates only; no intended behavior changes.**',
    `  The published files differ from ${previousTag} because of these changes:`,
    '',
    '  <!-- cspell:disable -->',
    '',
    ...commits.map((commit) => `  - ${commit.subject}`),
    '',
    '  <!-- cspell:enable -->',
    '',
  ].join('\n');
  const insertAt = heading.index + heading[0].length;
  let result = `${changelog.slice(0, insertAt)}\n\n${section}${changelog.slice(insertAt).replace(/^\n+/u, '\n')}`;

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
    async findPullRequest(branch) {
      const owner = repository.split('/', 1)[0];
      const pulls = expectOk(
        await request(
          'GET',
          `${repo}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`,
        ),
        'Listing pull requests',
      );
      return pulls[0] ?? null;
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
export const releasePullRequestBody = ({ version, previousTag, commits, issueNumber }) =>
  [
    '## Summary',
    '',
    `v${version} をリリースします。このプルリクエストは、自動で作られました（\`.github/workflows/release-status.yml\`）。`,
    '',
    `\`${previousTag}\` のあとに入った変更は、どれも「リリースが要らない変更」ですが、公開されるファイルが変わっていたため、パッチのリリースとします。`,
    '',
    '含まれる変更:',
    '',
    ...commits.map((commit) => `- ${commit.subject}`),
    '',
    'このプルリクエストを取り込むと、`Release` の処理が、npm への公開、タグ付け、GitHub Release の作成を行います。',
    '',
    '## Type of change',
    '',
    '- [ ] feat: New feature',
    '- [ ] fix: Bug fix',
    '- [ ] refactor: Code change that neither fixes a bug nor adds a feature',
    '- [ ] docs: Documentation only',
    '- [ ] test: Adding or refactoring tests',
    '- [x] chore: Build / tooling / dependency updates',
    '',
    '## Breaking change',
    '',
    'None',
    '',
    '## Test plan',
    '',
    '検査（CI と CodeQL）は、このプルリクエストのブランチに対して、別に起動してあります。結果を確かめてから、取り込んでください。',
    '',
    '## Related issues / PRs',
    '',
    issueNumber === null || issueNumber === undefined ? 'None' : `Closes #${issueNumber}`,
    '',
  ].join('\n');

const openReleasePullRequest = async (github, context) => {
  const {
    version,
    previousTag,
    commits,
    repository,
    defaultBranch,
    commitMessage,
    pullRequestTitle,
    issueNumber,
    dryRun,
  } = context;
  const branch = `release/v${version}`;
  const today = new Date().toISOString().slice(0, 10);

  const existing = github === null ? null : await github.findPullRequest(branch);
  if (existing !== null) {
    console.log(`A release pull request already exists: #${existing.number}`);
    return existing;
  }
  if (remoteBranchExists(branch)) {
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
  const changelog = insertChangelogEntry(readFileSync(changelogPath, 'utf8'), {
    version,
    previousTag,
    date: today,
    commits,
    repository,
  });

  if (dryRun) {
    console.log(`[dry-run] Would open ${branch} with package.json ${currentVersion} -> ${version}`);
    console.log(changelog.slice(0, changelog.indexOf(`## [${currentVersion}]`)));
    return { number: 0 };
  }

  writeFileSync(packagePath, packageText.replace(versionField, `"version": "${version}"`));
  writeFileSync(changelogPath, changelog);
  run('pnpm', ['exec', 'prettier', '--write', 'CHANGELOG.md', 'package.json'], {
    stdio: 'inherit',
  });

  git('config', 'user.name', 'github-actions[bot]');
  git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
  git('switch', '--create', branch);
  git('add', 'package.json', 'CHANGELOG.md');
  git('commit', '--message', commitMessage.replaceAll('{version}', version));
  git('push', 'origin', branch);

  const pullRequest = await github.createPullRequest(
    pullRequestTitle.replaceAll('{version}', version),
    branch,
    defaultBranch,
    releasePullRequestBody({ version, previousTag, commits, issueNumber }),
  );
  // Pull requests opened with the workflow token do not start other
  // workflows, so the checks are started explicitly.
  await github.dispatchWorkflow('ci.yml', branch);
  await github.dispatchWorkflow('codeql.yml', branch);
  git('switch', '--detach', 'HEAD~1');
  console.log(`Opened release pull request #${pullRequest.number}`);
  return pullRequest;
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
  // The tracking issue comes first, so that a release pull request can link
  // to it.
  let issue = null;
  let number = null;
  if (!dryRun) {
    await github.ensureLabel();
    issue = await github.findStatusIssue();
    number = issue?.number ?? null;
    if (issue === null) {
      const initial = { tag, version, classification, artifactChanged, releasePullRequest: null };
      const created = await github.createIssue(renderTitle(initial), renderStatus(initial));
      number = created.number;
      await github.unpinClosedStatusIssues();
      await github.pinIssue(created.node_id);
      console.log(`Created tracking issue #${number}`);
    }
  }

  let releasePullRequest = null;
  if (artifactChanged && classification.needed.length === 0) {
    releasePullRequest = await openReleasePullRequest(github, {
      version: nextVersion(version, 'patch'),
      previousTag: tag,
      commits,
      repository,
      defaultBranch: process.env.DEFAULT_BRANCH ?? 'main',
      commitMessage: process.env.RELEASE_COMMIT_MESSAGE ?? 'release: v{version}',
      pullRequestTitle: process.env.RELEASE_PULL_REQUEST_TITLE ?? 'release: v{version}',
      issueNumber: number,
      dryRun,
    });
  }

  const status = {
    tag,
    version,
    classification,
    artifactChanged,
    releasePullRequest,
    issueNumber: number,
  };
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
