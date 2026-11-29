import type { AccountInfo, Commit, Repo } from './types';
import { openRepo, RepoHost, type Progress } from './loadRepo';

export const GITHUB_API = 'https://api.github.com';

export interface GhAccount {
  login: string;
  name: string | null;
  id: number;
  isOrg: boolean;
  avatarUrl: string;
  publicRepos: number;
}

export interface GhRepo {
  name: string;
  fullName: string;
  description: string | null;
  fork: boolean;
  archived: boolean;
  /** Size reported by GitHub, in KB. Zero means the repository is empty. */
  sizeKb: number;
  pushedAt: string | null;
  language: string | null;
  stars: number;
  cloneUrl: string;
}

/** Repositories above this size start unselected: they take long to download through the proxy. */
export const LARGE_REPO_KB = 50 * 1024;

/**
 * Recognizes a GitHub account: `login`, `@login`, `github.com/login` or the
 * full profile URL. Returns null for anything else, including `owner/repo`.
 */
export function parseAccountInput(input: string): string | null {
  const text = input.trim().replace(/\/+$/, '');
  const login = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
  const bare = text.replace(/^@/, '');
  if (login.test(bare)) return bare;
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(text);
  if (m && login.test(m[1])) return m[1];
  return null;
}

async function api<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${GITHUB_API}${path}`, { headers: { Accept: 'application/vnd.github+json' }, signal });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new Error('Não consegui falar com a API do GitHub. Confira a sua conexão.');
  }
  if (res.ok) return res.json() as Promise<T>;
  if (res.status === 404) throw new Error('NOT_FOUND');
  const limited =
    res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(await res.clone().text().catch(() => ''));
  if ((res.status === 403 || res.status === 429) && limited) {
    const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
    const when = reset ? new Date(reset).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : 'daqui a pouco';
    throw new Error(
      `A API do GitHub limita visitantes a 60 consultas por hora, e esse limite acabou. Tente de novo às ${when}.`,
    );
  }
  throw new Error(`A API do GitHub respondeu com erro ${res.status}.`);
}

interface RawUser {
  login: string;
  name: string | null;
  id: number;
  type: string;
  avatar_url: string;
  public_repos: number;
}

interface RawRepo {
  name: string;
  full_name: string;
  description: string | null;
  fork: boolean;
  archived: boolean;
  size: number;
  pushed_at: string | null;
  language: string | null;
  stargazers_count: number;
  clone_url: string;
}

const CACHE_PREFIX = 'git-retrospectiva:account:';
const CACHE_MS = 15 * 60_000;

function readCache(login: string) {
  try {
    const raw = sessionStorage.getItem(CACHE_PREFIX + login.toLowerCase());
    if (!raw) return null;
    const data = JSON.parse(raw) as { at: number; account: GhAccount; repos: GhRepo[] };
    return Date.now() - data.at < CACHE_MS ? data : null;
  } catch {
    return null;
  }
}

function writeCache(account: GhAccount, repos: GhRepo[]) {
  try {
    sessionStorage.setItem(CACHE_PREFIX + account.login.toLowerCase(), JSON.stringify({ at: Date.now(), account, repos }));
  } catch {
    // Caching only saves API calls; it is fine when storage is unavailable.
  }
}

/** Fetches the profile and every public repository the account owns, newest push first. */
export async function fetchAccount(login: string, signal?: AbortSignal): Promise<{ account: GhAccount; repos: GhRepo[] }> {
  const cached = readCache(login);
  if (cached) return cached;
  let user: RawUser;
  try {
    user = await api<RawUser>(`/users/${encodeURIComponent(login)}`, signal);
  } catch (e) {
    if (e instanceof Error && e.message === 'NOT_FOUND') throw new Error(`Não encontrei a conta "${login}" no GitHub.`);
    throw e;
  }
  const account: GhAccount = {
    login: user.login,
    name: user.name,
    id: user.id,
    isOrg: user.type === 'Organization',
    avatarUrl: user.avatar_url,
    publicRepos: user.public_repos,
  };
  const repos: GhRepo[] = [];
  const base = account.isOrg
    ? `/orgs/${encodeURIComponent(user.login)}/repos?type=public&sort=pushed`
    : `/users/${encodeURIComponent(user.login)}/repos?type=owner&sort=pushed`;
  // 10 pages of 100 cover 1000 repositories, far more than anyone will download.
  for (let page = 1; page <= 10; page++) {
    const batch = await api<RawRepo[]>(`${base}&per_page=100&page=${page}`, signal);
    for (const r of batch) {
      repos.push({
        name: r.name,
        fullName: r.full_name,
        description: r.description,
        fork: r.fork,
        archived: r.archived,
        sizeKb: r.size,
        pushedAt: r.pushed_at,
        language: r.language,
        stars: r.stargazers_count,
        cloneUrl: r.clone_url,
      });
    }
    if (batch.length < 100) break;
  }
  repos.sort((a, b) => (b.pushedAt ?? '').localeCompare(a.pushedAt ?? ''));
  writeCache(account, repos);
  return { account, repos };
}

export type RepoStatus =
  | { state: 'waiting' }
  | { state: 'loading'; progress: Progress }
  | { state: 'done'; commits: number }
  | { state: 'failed'; reason: string }
  | { state: 'skipped' };

/**
 * Clones the chosen repositories one after the other into a shared worker and
 * combines their histories. A repository that fails is reported and skipped.
 * `shouldStop` is checked between repositories, so the user can keep what was
 * already downloaded.
 */
export async function openAccount(
  account: GhAccount,
  repos: GhRepo[],
  corsProxy: string,
  onStatus: (index: number, status: RepoStatus) => void,
  shouldStop: () => boolean,
): Promise<Repo> {
  const host = new RepoHost();
  const loaded: { gh: GhRepo; repo: Repo }[] = [];
  const failed: AccountInfo['failed'] = [];
  for (let i = 0; i < repos.length; i++) {
    const gh = repos[i];
    if (shouldStop()) {
      onStatus(i, { state: 'skipped' });
      continue;
    }
    onStatus(i, { state: 'loading', progress: { label: 'Conectando', done: 0, total: 0 } });
    try {
      const repo = await openRepo({ kind: 'url', url: gh.cloneUrl, corsProxy }, (progress) => onStatus(i, { state: 'loading', progress }), host);
      if (!repo.commits.length) throw new Error('sem commits');
      loaded.push({ gh, repo });
      onStatus(i, { state: 'done', commits: repo.commits.length });
    } catch (e) {
      const reason = shortReason(e);
      failed.push({ name: gh.name, reason });
      onStatus(i, { state: 'failed', reason });
    }
  }
  if (!loaded.length) {
    host.terminate();
    throw new Error(
      failed.length
        ? `Não consegui baixar nenhum repositório. ${failed[0].name}: ${failed[0].reason}`
        : 'Nenhum repositório foi baixado.',
    );
  }
  return combineRepos(account, loaded, failed, () => host.terminate());
}

function shortReason(e: unknown) {
  const message = e instanceof Error ? e.message : String(e);
  if (/sem commits|Could not find|HEAD/i.test(message)) return 'repositório vazio';
  const http = /HTTP Error: (\d+)/.exec(message);
  if (http) return `o proxy ou o GitHub respondeu com erro ${http[1]}`;
  if (/rede|network|fetch|CORS/i.test(message)) return 'falha de rede ou do proxy';
  if (/acessar/i.test(message)) return 'acesso negado';
  return message.length > 80 ? message.slice(0, 77) + '…' : message;
}

/**
 * Merges several histories into one. Commits keep the name of their
 * repository, and a commit present in two repositories (a copied history)
 * counts once.
 */
export function combineRepos(
  account: Pick<GhAccount, 'login' | 'name' | 'id' | 'isOrg' | 'avatarUrl'>,
  loaded: { gh: Pick<GhRepo, 'name'>; repo: Repo }[],
  failed: AccountInfo['failed'] = [],
  dispose?: () => void,
): Repo {
  const seen = new Set<string>();
  const commits: Commit[] = [];
  const owner = new Map<Commit, Repo>();
  for (const { gh, repo } of loaded) {
    for (const c of repo.commits) {
      if (seen.has(c.hash)) continue;
      seen.add(c.hash);
      c.repo = gh.name;
      commits.push(c);
      owner.set(c, repo);
    }
  }
  commits.sort((a, b) => b.time - a.time);
  return {
    name: account.login,
    commits,
    account: {
      login: account.login,
      name: account.name,
      id: account.id,
      isOrg: account.isOrg,
      avatarUrl: account.avatarUrl,
      repos: loaded.map((l) => l.gh.name),
      failed,
    },
    async loadDiffs(selected, onProgress) {
      const groups = new Map<Repo, Commit[]>();
      for (const c of selected) {
        const r = owner.get(c);
        if (!r || c.files) continue;
        groups.set(r, [...(groups.get(r) ?? []), c]);
      }
      const total = [...groups.values()].reduce((n, g) => n + g.length, 0);
      let before = 0;
      let k = 0;
      for (const [r, group] of groups) {
        k++;
        const label = `Analisando as mudanças de ${loaded.find((l) => l.repo === r)?.gh.name} (${k} de ${groups.size})`;
        onProgress(before, total, label);
        await r.loadDiffs(group, (done) => onProgress(before + done, total, label));
        before += group.length;
      }
    },
    dispose,
  };
}

/** Emails and names that GitHub would attribute to this account. */
export function accountIdentity(account: Pick<AccountInfo, 'login' | 'name' | 'id'>, authors: { email: string; name: string }[]) {
  const login = account.login.toLowerCase();
  const name = account.name?.trim().toLowerCase();
  const noreply = [`${account.id}+${login}@users.noreply.github.com`, `${login}@users.noreply.github.com`];
  return authors
    .filter((a) => {
      const n = a.name.trim().toLowerCase();
      return noreply.includes(a.email) || n === login || (!!name && n === name);
    })
    .map((a) => a.email);
}
