import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { realRunner, setRunner } from '../engine/exec.js';
import {
  addLabel,
  availableRepos,
  commentIssue,
  ensureLabel,
  GhError,
  headChecks,
  issueState,
  mergeCityPR,
  mergedPRs,
  mergePR,
  MergeMethodError,
  openIssues,
  prTitle,
  removeLabel,
} from '../engine/github.js';
import { setUp, tearDown } from './guild-fixtures.js';

afterEach(() => {
  setRunner(realRunner);
});

test('prTitle drops an emoji cut in half at 240 units', () => {
  const t = prTitle('a'.repeat(239) + '😀');
  assert.equal(t.length, 239);
  assert.doesNotMatch(t, /[\ud800-\udbff](?![\udc00-\udfff])/);
  assert.equal(prTitle('  '), 'Palimpsest change');
  assert.equal(prTitle('a  b'), 'a b');
});

test('availableRepos maps gh json', async () => {
  setRunner(async (cmd, args) => {
    assert.equal(cmd, 'gh');
    assert.deepEqual(args, [
      'repo',
      'list',
      '--limit',
      '500',
      '--json',
      'nameWithOwner,isPrivate,description,primaryLanguage,defaultBranchRef',
    ]);
    const rows = [
      {
        nameWithOwner: 'acme/widgets',
        isPrivate: true,
        description: 'Widgets for acme',
        primaryLanguage: null,
        defaultBranchRef: null,
      },
      {
        nameWithOwner: 'acme/gadgets',
        isPrivate: false,
        description: null,
        primaryLanguage: { name: 'TypeScript' },
        defaultBranchRef: { name: 'trunk' },
      },
    ];
    return { stdout: JSON.stringify(rows), stderr: '', code: 0 };
  });

  const repos = await availableRepos();

  assert.deepEqual(repos, [
    {
      fullName: 'acme/widgets',
      private: true,
      description: 'Widgets for acme',
      language: null,
      defaultBranch: 'main',
    },
    {
      fullName: 'acme/gadgets',
      private: false,
      description: null,
      language: 'TypeScript',
      defaultBranch: 'trunk',
    },
  ]);
});

// additions/deletions are not requested: GitHub computes them per PR, and on a
// repo with a few hundred merged PRs (AllStreets/ONEXUS-Agents, 312) the
// GraphQL query fails every time with "HTTP 502: 502 Bad Gateway". A PR
// floor's size comes from its merge commit's diff in the mirror instead.
test('mergedPRs asks gh only for what GitHub can list cheaply', async () => {
  setRunner(async (cmd, args) => {
    assert.equal(cmd, 'gh');
    assert.deepEqual(args, [
      'pr',
      'list',
      '-R',
      'acme/widgets',
      '--state',
      'merged',
      '--limit',
      '2000',
      '--json',
      'number,title,mergedAt,mergeCommit,url,headRefName',
    ]);
    const rows = [
      {
        number: 12,
        title: 'Add widget polish',
        mergedAt: '2026-01-02T03:04:05Z',
        mergeCommit: { oid: 'abc123' },
        url: 'https://github.com/acme/widgets/pull/12',
        headRefName: 'feature/polish',
      },
      {
        number: 13,
        title: 'Remove dead code',
        mergedAt: '2026-01-03T03:04:05Z',
        mergeCommit: null,
        url: 'https://github.com/acme/widgets/pull/13',
        headRefName: 'palimpsest/j9',
      },
    ];
    return { stdout: JSON.stringify(rows), stderr: '', code: 0 };
  });

  const prs = await mergedPRs('acme/widgets');

  assert.deepEqual(prs, [
    {
      number: 12,
      title: 'Add widget polish',
      mergedAt: '2026-01-02T03:04:05Z',
      mergeSha: 'abc123',
      url: 'https://github.com/acme/widgets/pull/12',
      headRefName: 'feature/polish',
    },
    {
      number: 13,
      title: 'Remove dead code',
      mergedAt: '2026-01-03T03:04:05Z',
      mergeSha: null,
      url: 'https://github.com/acme/widgets/pull/13',
      headRefName: 'palimpsest/j9',
    },
  ]);
});

test('GhError kind missing when gh is not installed', async () => {
  setRunner(async () => {
    const err = new Error('spawn gh ENOENT') as Error & { code: string };
    err.code = 'ENOENT';
    throw err;
  });

  await assert.rejects(availableRepos(), (err) => {
    assert.ok(err instanceof GhError);
    assert.equal(err.kind, 'missing');
    assert.match(err.message, /gh auth login/);
    return true;
  });
});

test('GhError kind auth when gh auth fails', async () => {
  setRunner(async (cmd, args) => {
    if (args[0] === 'auth') {
      return { stdout: '', stderr: 'not logged in', code: 1 };
    }
    return { stdout: '', stderr: 'some repo list failure', code: 1 };
  });

  await assert.rejects(availableRepos(), (err) => {
    assert.ok(err instanceof GhError);
    assert.equal(err.kind, 'auth');
    assert.match(err.message, /gh auth login/);
    return true;
  });
});

test('GhError kind network, in plain words, when gh auth status fails offline', async () => {
  for (const out of [
    'error connecting to api.github.com',
    'dial tcp: lookup api.github.com: no such host',
    'dial tcp 140.82.112.5:443: connect: no route to host',
    'Get "https://api.github.com/": context deadline exceeded: i/o timeout',
    'dial tcp 140.82.112.5:443: connect: connection refused',
    'read tcp: read: connection reset by peer',
    // Dec 20: during GitHub's outages the log said "Not logged in" 257 times while he was logged in all along
    'Post "https://api.github.com/graphql": net/http: TLS handshake timeout',
    'HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)',
    'HTTP 502: Bad Gateway (https://api.github.com/)',
    'HTTP 503: Service Unavailable',
  ]) {
    setRunner(async (cmd, args) => {
      if (args[0] === 'auth') return { stdout: '', stderr: out, code: 1 };
      return { stdout: '', stderr: 'some repo list failure', code: 1 };
    });

    await assert.rejects(availableRepos(), (err) => {
      assert.ok(err instanceof GhError);
      assert.equal(err.kind, 'network', out);
      assert.match(err.message, /network/i);
      assert.doesNotMatch(err.message, /logged in|gh auth login/);
      return true;
    });
  }
});

test('GhError kind network when gh auth status fails but the login is still stored (Dec 20)', async () => {
  setRunner(async (cmd, args) => {
    if (args[0] === 'auth' && args[1] === 'token') return { stdout: 'stored-token\n', stderr: '', code: 0 };
    if (args[0] === 'auth') return { stdout: '', stderr: 'X Failed to log in to github.com account AllStreets (keyring)\n- The token in keyring is invalid.', code: 1 };
    return { stdout: '', stderr: 'some repo list failure', code: 1 };
  });

  await assert.rejects(availableRepos(), (err) => {
    assert.ok(err instanceof GhError);
    assert.equal(err.kind, 'network');
    assert.match(err.message, /Cannot reach GitHub/);
    assert.doesNotMatch(err.message, /stored-token|gh auth login/);
    return true;
  });
});

test('GhError kind other when gh fails for another reason and auth is fine', async () => {
  setRunner(async (cmd, args) => {
    if (args[0] === 'auth') return { stdout: '', stderr: '', code: 0 };
    return { stdout: '', stderr: 'HTTP 500: server broke', code: 1 };
  });

  await assert.rejects(availableRepos(), (err) => {
    assert.ok(err instanceof GhError);
    assert.equal(err.kind, 'other');
    assert.match(err.message, /HTTP 500/);
    return true;
  });
});

test('GhError kind notfound when gh cannot resolve the repo', async () => {
  setRunner(async (cmd, args) => {
    if (args[0] === 'auth') {
      return { stdout: '', stderr: '', code: 0 };
    }
    return {
      stdout: '',
      stderr: "GraphQL: Could not resolve to a Repository with the name 'acme/ghost'. (repository)",
      code: 1,
    };
  });

  await assert.rejects(mergedPRs('acme/ghost'), (err) => {
    assert.ok(err instanceof GhError);
    assert.equal(err.kind, 'notfound');
    return true;
  });
});

test('openIssues asks gh for one label, open issues only, and flattens labels and author', async () => {
  const calls: string[][] = [];
  setRunner(async (cmd, args) => {
    assert.equal(cmd, 'gh');
    calls.push(args);
    const rows = [
      {
        number: 7,
        title: 'Fix the header',
        body: 'It wraps.',
        labels: [{ name: 'palimpsest:high' }, { name: 'bug' }],
        url: 'https://github.com/acme/widgets/issues/7',
        author: { login: 'connor' },
        updatedAt: '2026-11-09T10:00:00Z',
      },
    ];
    return { stdout: JSON.stringify(rows), stderr: '', code: 0 };
  });

  const issues = await openIssues('acme/widgets', 'palimpsest:high');

  assert.deepEqual(calls, [
    [
      'issue',
      'list',
      '-R',
      'acme/widgets',
      '--label',
      'palimpsest:high',
      '--state',
      'open',
      '--limit',
      '200',
      '--json',
      'number,title,body,labels,url,author,updatedAt',
    ],
  ]);
  assert.deepEqual(issues, [
    {
      number: 7,
      title: 'Fix the header',
      body: 'It wraps.',
      labels: ['palimpsest:high', 'bug'],
      url: 'https://github.com/acme/widgets/issues/7',
      author: 'connor',
      updatedAt: '2026-11-09T10:00:00Z',
    },
  ]);
});

test('issueState reads the state of one issue', async () => {
  setRunner(async (cmd, args) => {
    assert.equal(cmd, 'gh');
    assert.deepEqual(args, ['issue', 'view', '12', '-R', 'acme/widgets', '--json', 'state']);
    return { stdout: JSON.stringify({ state: 'CLOSED' }), stderr: '', code: 0 };
  });
  assert.equal(await issueState('acme/widgets', 12), 'CLOSED');
});

test('addLabel, removeLabel and commentIssue go through gh issue edit and gh issue comment', async () => {
  const calls: string[][] = [];
  setRunner(async (_cmd, args) => {
    calls.push(args);
    return { stdout: '', stderr: '', code: 0 };
  });

  await addLabel('acme/widgets', 3, 'palimpsest:done');
  await removeLabel('acme/widgets', 3, 'palimpsest');
  await commentIssue('acme/widgets', 3, 'Merged in https://github.com/acme/widgets/pull/9');

  assert.deepEqual(calls, [
    ['issue', 'edit', '3', '-R', 'acme/widgets', '--add-label', 'palimpsest:done'],
    ['issue', 'edit', '3', '-R', 'acme/widgets', '--remove-label', 'palimpsest'],
    ['issue', 'comment', '3', '-R', 'acme/widgets', '--body', 'Merged in https://github.com/acme/widgets/pull/9'],
  ]);
});

test('ensureLabel creates the label only when the repo lacks it', async () => {
  const calls: string[][] = [];
  let existing = ['bug', 'palimpsest'];
  setRunner(async (_cmd, args) => {
    calls.push(args);
    if (args[0] === 'label' && args[1] === 'list') {
      return { stdout: JSON.stringify(existing.map((name) => ({ name }))), stderr: '', code: 0 };
    }
    return { stdout: '', stderr: '', code: 0 };
  });

  await ensureLabel('acme/widgets', 'palimpsest:done');
  assert.deepEqual(calls[0], ['label', 'list', '-R', 'acme/widgets', '--limit', '1000', '--json', 'name']);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].slice(0, 5), ['label', 'create', 'palimpsest:done', '-R', 'acme/widgets']);

  calls.length = 0;
  existing = ['palimpsest:done'];
  await ensureLabel('acme/widgets', 'palimpsest:done');
  assert.equal(calls.length, 1, 'a label already there is not created again');
  assert.equal(calls[0][1], 'list');
});

test('a malformed repo name never reaches gh', async () => {
  const calls: string[][] = [];
  setRunner(async (_cmd, args) => {
    calls.push(args);
    return { stdout: '[]', stderr: '', code: 0 };
  });
  for (const bad of ['--repo=evil/x', 'acme', 'acme/widgets/extra', 'acme/wid gets', '-x/y', 'acme/-y', '']) {
    await assert.rejects(openIssues(bad, 'palimpsest'), /repo name/);
    await assert.rejects(issueState(bad, 1), /repo name/);
    await assert.rejects(addLabel(bad, 1, 'x'), /repo name/);
    await assert.rejects(removeLabel(bad, 1, 'x'), /repo name/);
    await assert.rejects(commentIssue(bad, 1, 'x'), /repo name/);
    await assert.rejects(ensureLabel(bad, 'x'), /repo name/);
    await assert.rejects(mergedPRs(bad), /repo name/);
  }
  await assert.rejects(issueState('acme/widgets', -1), /issue number/);
  assert.equal(calls.length, 0);
});

test('the real runner refuses gh inside a test run', async () => {
  await assert.rejects(realRunner('gh', ['auth', 'status']), /refused in tests/);
});

test('with the real runner on a temp home mergePR is refused before any gh call (Phase 4 Task 17)', async () => {
  setUp('github-merge');
  try {
    setRunner(realRunner);
    // the Task 5 guard answers first; the test runner's own refusal of gh would say "refused in tests"
    await assert.rejects(mergePR('acme/widgets', 9, 'b'.repeat(40)), /not the real data home/);
    // and with a fake runner, bad arguments never reach gh
    const calls: string[][] = [];
    setRunner(async (_cmd, args) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    });
    await assert.rejects(mergePR('--repo=evil/x', 9, 'b'.repeat(40)), /repo name/);
    await assert.rejects(mergePR('acme/widgets', 0, 'b'.repeat(40)), /issue number/);
    await assert.rejects(mergePR('acme/widgets', 9, '--force'), /head sha/);
    await assert.rejects(mergePR('acme/widgets', 9, 'b'.repeat(39)), /head sha/);
    assert.equal(calls.length, 0);
    // the one call it makes
    await mergePR('acme/widgets', 9, 'b'.repeat(40));
    assert.deepEqual(calls, [['pr', 'merge', '9', '--repo', 'acme/widgets', '--merge', '--match-head-commit', 'b'.repeat(40)]]);
  } finally {
    await tearDown();
  }
});

test('only a merge-method refusal is a MergeMethodError; any other failed merge is a plain GhError', async () => {
  const answer = (stderr: string) => setRunner(async (_cmd, args) => (args[0] === 'auth' ? { stdout: '', stderr: '', code: 0 } : { stdout: '', stderr, code: 1 }));
  for (const text of [
    'GraphQL: Merge commits are not allowed on this repository. (mergePullRequest)',
    'X merge method "merge" is not allowed on this repository',
    "X 'merge' is not a valid merge method for this repository",
  ]) {
    answer(text);
    await assert.rejects(mergePR('acme/widgets', 9, 'b'.repeat(40)), (err: unknown) => err instanceof MergeMethodError && /allows only squash or rebase merges/.test((err as Error).message) && (err as Error).message.includes(text));
  }
  for (const text of [
    'X Pull request #9 is not mergeable: the head branch was modified.',
    'X Pull request #9 is not mergeable: the merge commit cannot be cleanly created.',
    'HTTP 405: Base branch was modified. Review and try the merge again.',
    'GraphQL: Pull request is not mergeable (mergePullRequest)',
  ]) {
    answer(text);
    await assert.rejects(mergePR('acme/widgets', 9, 'b'.repeat(40)), (err: unknown) => err instanceof GhError && !(err instanceof MergeMethodError) && (err as Error).message.includes(text));
  }
});

test('no merge argv carries --admin, --auto or --delete-branch, on any path', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the not-ready retry waits a few seconds
  const sha = 'b'.repeat(40);
  const msg = { subject: 'Fix it (#9)', body: 'Palimpsest-Job: job-1\n' };
  const noSquash = 'GraphQL: Squash merges are not allowed on this repository. (mergePullRequest)';
  const noMergeCommit = 'GraphQL: Merge commits are not allowed on this repository. (mergePullRequest)';
  const review = 'GraphQL: At least 1 approving review is required. (mergePullRequest)';
  const notReady = 'GraphQL: Pull request is still being processed (mergePullRequest)';

  // What gh says to each call in turn ('' is success), and the styles the city then tries.
  const paths: { answers: string[]; styles: string[] }[] = [
    { answers: [''], styles: ['--squash'] },
    { answers: [noSquash, ''], styles: ['--squash', '--merge'] },
    { answers: [noSquash, noMergeCommit], styles: ['--squash', '--merge'] },
    { answers: [review], styles: ['--squash'] },
    { answers: [notReady, ''], styles: ['--squash', '--squash'] },
    { answers: [notReady, noSquash, ''], styles: ['--squash', '--squash', '--merge'] },
  ];
  const all: string[][] = [];
  const record = (answers: string[]) => {
    const calls: string[][] = [];
    setRunner(async (_cmd, args) => {
      if (args[0] !== 'pr' || args[1] !== 'merge') return { stdout: '', stderr: '', code: 0 };
      const stderr = answers[calls.length] ?? review;
      calls.push(args);
      all.push(args);
      return { stdout: '', stderr, code: stderr ? 1 : 0 };
    });
    return calls;
  };

  for (const { answers, styles } of paths) {
    const calls = record(answers);
    let done = false;
    const merging = mergeCityPR('acme/widgets', 9, sha, msg).finally(() => (done = true));
    while (!done) {
      await new Promise((ok) => setImmediate(ok));
      t.mock.timers.tick(5_000);
    }
    await merging;
    assert.deepEqual(calls.map((a) => a.find((w) => w === '--squash' || w === '--merge' || w === '--rebase')), styles);
  }
  for (const answer of ['', noMergeCommit, review]) {
    record([answer]);
    await mergePR('acme/widgets', 9, sha).catch(() => {});
  }

  assert.equal(all.length, paths.reduce((n, p) => n + p.styles.length, 0) + 3);
  for (const args of all) {
    assert.ok(!args.some((w) => /^--(admin|auto|delete-branch)(=|$)/.test(w)), args.join(' '));
    assert.equal(args[args.indexOf('--match-head-commit') + 1], sha, args.join(' '));
  }
});

// SMADP (Dec 2): the city merged PRs whose checks were red; it never read them.
test("headChecks reads a commit's check runs and statuses, and says red, pending, green or none", async () => {
  const SHA = 'a'.repeat(40);
  let runs = '';
  let statuses = '';
  const calls: string[][] = [];
  setRunner(async (cmd, args) => {
    assert.equal(cmd, 'gh');
    calls.push(args);
    if (args[1] === `repos/acme/widgets/commits/${SHA}/check-runs?per_page=100`) return { stdout: runs, stderr: '', code: 0 };
    if (args[1] === `repos/acme/widgets/commits/${SHA}/status`) return { stdout: statuses, stderr: '', code: 0 };
    return { stdout: '', stderr: `unexpected ${args.join(' ')}`, code: 1 };
  });
  assert.deepEqual(await headChecks('acme/widgets', SHA), { state: 'none', failing: [], pending: [] });
  assert.ok(calls.every((a) => a[0] === 'api'), 'reads only');

  runs = 'lint\tcompleted\tsuccess\ntests\tcompleted\tskipped\n';
  statuses = 'Vercel\tsuccess\n';
  assert.equal((await headChecks('acme/widgets', SHA)).state, 'green');

  runs = 'lint\tin_progress\t\ntests\tcompleted\tsuccess\n';
  statuses = 'Vercel\tpending\n';
  assert.deepEqual(await headChecks('acme/widgets', SHA), { state: 'pending', failing: [], pending: ['lint', 'Vercel'] });

  runs = 'lint\tcompleted\tfailure\ntests\tin_progress\t\nsetup\tcompleted\taction_required\n';
  statuses = 'Vercel\terror\n';
  assert.deepEqual(await headChecks('acme/widgets', SHA), { state: 'red', failing: ['lint', 'setup', 'Vercel'], pending: ['tests'] });

  await assert.rejects(headChecks('acme/widgets', 'nope'), /sha/);
  await assert.rejects(headChecks('bad name', SHA), /Bad repo name/);
});
