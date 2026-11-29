import { describe, expect, it } from 'vitest';
import { accountIdentity, combineRepos, parseAccountInput } from '../src/git/github';
import { parseGitLog } from '../src/git/loadRepo';
import { computeStats } from '../src/stats/compute';

describe('parseAccountInput', () => {
  it.each([
    ['gabrielsouto', 'gabrielsouto'],
    ['@gabrielsouto', 'gabrielsouto'],
    ['github.com/gabrielsouto', 'gabrielsouto'],
    ['https://github.com/gabrielsouto/', 'gabrielsouto'],
    ['https://github.com/gabrielsouto?tab=repositories', 'gabrielsouto'],
    ['gabrielsouto/git-retrospectiva', null],
    ['https://github.com/a/b', null],
    ['-ruim', null],
    ['https://gitlab.com/gabrielsouto', null],
  ])('%s', (input, expected) => {
    expect(parseAccountInput(input)).toBe(expected);
  });
});

const account = { login: 'ana', name: 'Ana Lima', id: 42, isOrg: false, avatarUrl: '' };

function makeAccount() {
  const app = parseGitLog(
    [
      '@@@a1||Ana Lima|ana@work.dev|2025-03-01T10:00:00-03:00|feat: app',
      '1\t0\tsrc/index.ts',
      '@@@a2||Ana Lima|42+ana@users.noreply.github.com|2025-03-02T10:00:00-03:00|fix: app',
      '2\t1\tsrc/index.ts',
      '@@@a3||Bruno|bruno@x.dev|2025-03-03T10:00:00-03:00|docs',
      '5\t0\tREADME.md',
    ].join('\n'),
    'app',
  );
  const lib = parseGitLog(
    [
      '@@@b1||Ana Lima|ana@work.dev|2024-06-01T10:00:00-03:00|primeira versão',
      '10\t0\tsrc/index.ts',
      '@@@b2||Ana Lima|ana@work.dev|2025-06-01T10:00:00-03:00|segunda',
      '3\t3\tsrc/index.ts',
      // A history copied from app shows up again and must count once.
      '@@@a1||Ana Lima|ana@work.dev|2025-03-01T10:00:00-03:00|feat: app',
      '1\t0\tsrc/index.ts',
    ].join('\n'),
    'lib',
  );
  return combineRepos(account, [
    { gh: { name: 'app' }, repo: app },
    { gh: { name: 'lib' }, repo: lib },
  ]);
}

describe('combineRepos', () => {
  it('merges histories, tags commits with their repository and drops duplicates', () => {
    const repo = makeAccount();
    expect(repo.name).toBe('ana');
    expect(repo.commits.map((c) => c.hash)).toEqual(['b2', 'a3', 'a2', 'a1', 'b1']);
    expect(repo.commits.find((c) => c.hash === 'a1')?.repo).toBe('app');
    expect(repo.account?.repos).toEqual(['app', 'lib']);
  });

  it('finds every email of the account owner', () => {
    const repo = makeAccount();
    const authors = [...new Map(repo.commits.map((c) => [c.email, { email: c.email, name: c.author }])).values()];
    expect(accountIdentity(account, authors).sort()).toEqual(['42+ana@users.noreply.github.com', 'ana@work.dev']);
  });

  it('ranks repositories, keeps file paths apart and spots new projects', () => {
    const repo = makeAccount();
    const s = computeStats(repo.name, repo.commits, {
      period: { kind: 'year', year: 2025 },
      email: null,
      emails: ['ana@work.dev', '42+ana@users.noreply.github.com'],
    }, 'Ana Lima');
    expect(s.totalCommits).toBe(3);
    expect(s.repoCount).toBe(2);
    expect(s.repos.map((r) => [r.name, r.commits])).toEqual([['app', 2], ['lib', 1]]);
    expect(s.repos[0].language).toBe('TypeScript');
    expect(s.topFiles.map((f) => f.path).sort()).toEqual(['app/src/index.ts', 'lib/src/index.ts']);
    // app started in 2025; lib already existed in 2024.
    expect(s.newRepos.map((r) => r.name)).toEqual(['app']);
    expect(s.contributors).toHaveLength(1);
    expect(s.authorLabel).toBe('Ana Lima');
  });

  it('leaves single repositories unchanged', () => {
    const one = parseGitLog('@@@x||Ana|a@x.dev|2025-01-01T10:00:00Z|um\n1\t0\ta.ts');
    const s = computeStats('one', one.commits, { period: { kind: 'all' }, email: null });
    expect(s.repoCount).toBe(1);
    expect(s.repos).toEqual([]);
    expect(s.topFiles[0].path).toBe('a.ts');
  });
});
