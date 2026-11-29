import type { Commit, Repo } from './types';
import type { WorkerRequest, WorkerResponse, WorkerSource } from './reader.worker';

export type Progress = { label: string; done: number; total: number };

export const supportsDirectoryPicker = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

export async function pickDirectory(): Promise<FileSystemDirectoryHandle> {
  const picker = (window as unknown as { showDirectoryPicker: (o?: object) => Promise<FileSystemDirectoryHandle> })
    .showDirectoryPicker;
  return picker({ mode: 'read', id: 'git-retrospectiva' });
}

export function filesFromInput(list: FileList) {
  return [...list]
    .filter((f) => f.webkitRelativePath.includes('/.git/') || f.webkitRelativePath.startsWith('.git/'))
    .map((file) => ({ path: file.webkitRelativePath, file }));
}

/**
 * Owns one reader worker. Requests are queued, so several repositories can
 * share the worker without their messages getting mixed up.
 */
export class RepoHost {
  private worker = new Worker(new URL('./reader.worker.ts', import.meta.url), { type: 'module' });
  private queue: Promise<unknown> = Promise.resolve();
  private pending: { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void; onProgress: (p: Progress) => void } | null = null;
  private nextId = 0;

  constructor() {
    this.worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      if (msg.type === 'progress') this.pending?.onProgress(msg);
      else if (msg.type === 'error') this.pending?.reject(new Error(msg.message));
      else this.pending?.resolve(msg);
    };
    this.worker.onerror = (ev) => this.pending?.reject(new Error(ev.message || 'Falha no worker'));
  }

  newId() {
    return `r${this.nextId++}`;
  }

  request(req: WorkerRequest, onProgress: (p: Progress) => void = () => {}): Promise<WorkerResponse> {
    const run = () =>
      new Promise<WorkerResponse>((resolve, reject) => {
        this.pending = { resolve, reject, onProgress };
        this.worker.postMessage(req);
      }).finally(() => {
        this.pending = null;
      });
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  terminate() {
    this.worker.terminate();
  }
}

/**
 * Opens a repository in a worker. Without a host, the repository gets a worker
 * of its own that `dispose` terminates.
 */
export async function openRepo(source: WorkerSource, onProgress: (p: Progress) => void, shared?: RepoHost): Promise<Repo> {
  const host = shared ?? new RepoHost();
  const id = host.newId();
  let res: WorkerResponse;
  try {
    res = await host.request({ type: 'open', id, source }, onProgress);
  } catch (e) {
    if (!shared) host.terminate();
    throw e;
  }
  if (res.type !== 'opened') throw new Error('Resposta inesperada');
  return {
    name: res.name,
    commits: res.commits,
    async loadDiffs(commits, progress) {
      const todo = commits.filter((c) => !c.files);
      if (!todo.length) return;
      const byHash = new Map(todo.map((c) => [c.hash, c]));
      const out = await host.request({ type: 'diff', id, hashes: todo.map((c) => c.hash) }, (p) => progress(p.done, p.total));
      if (out.type !== 'diffs') throw new Error('Resposta inesperada');
      for (const r of out.results) {
        const c = byHash.get(r.hash);
        if (c) c.files = r.files;
      }
    },
    dispose() {
      if (shared) host.request({ type: 'close', id }).catch(() => {});
      else host.terminate();
    },
  };
}

export const DEFAULT_CORS_PROXY = 'https://cors.isomorphic-git.org';

/**
 * Accepts `owner/repo`, `github.com/owner/repo` or any https git URL and
 * returns a URL git can clone, or null when the input is not recognizable.
 */
export function normalizeRepoUrl(input: string): string | null {
  const text = input.trim().replace(/\/+$/, '');
  if (/^[\w.-]+\/[\w.-]+$/.test(text)) return `https://github.com/${text.replace(/\.git$/, '')}.git`;
  const withScheme = /^https?:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (!url.hostname.includes('.')) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.hostname === 'github.com' || url.hostname === 'www.github.com') {
    // Drop /tree/main, /pulls etc. so links copied from the browser work.
    if (parts.length < 2) return null;
    return `https://github.com/${parts[0]}/${parts[1].replace(/\.git$/, '')}.git`;
  }
  if (!parts.length) return null;
  return `${url.origin}${url.pathname}`;
}

/** The command users run to produce input for {@link parseGitLog}. */
export const GIT_LOG_COMMAND =
  "git log --numstat --date=iso-strict --format='@@@%H|%P|%an|%ae|%ad|%s'";

export function parseGitLog(text: string, name = 'repositório'): Repo {
  const commits: Commit[] = [];
  let current: Commit | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.startsWith('@@@')) {
      const [hash, parents, author, email, date, ...subject] = line.slice(3).split('|');
      const m = /([+-])(\d\d):?(\d\d)$/.exec(date ?? '');
      const tz = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
      const time = Date.parse(date);
      if (!hash || Number.isNaN(time)) {
        current = null;
        continue;
      }
      current = {
        hash,
        author: author || 'desconhecido',
        email: (email || author || '').toLowerCase(),
        time,
        tz,
        message: subject.join('|'),
        parents: parents ? parents.split(' ').filter(Boolean).length : 0,
        files: [],
      };
      commits.push(current);
    } else if (current && line) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
      if (!m) continue;
      const binary = m[1] === '-';
      current.files!.push({
        path: renameTarget(m[3]),
        added: binary ? 0 : Number(m[1]),
        removed: binary ? 0 : Number(m[2]),
        binary,
      });
    }
  }
  if (!commits.length) throw new Error('Não encontrei commits nesse texto. Use o comando exatamente como mostrado.');
  return { name, commits, loadDiffs: async () => {} };
}

/** numstat prints renames as `dir/{old => new}/file` or `old => new`. */
function renameTarget(path: string) {
  if (!path.includes(' => ')) return path;
  const brace = /^(.*)\{(.*) => (.*)\}(.*)$/.exec(path);
  if (brace) return (brace[1] + brace[3] + brace[4]).replace(/\/\//g, '/');
  return path.split(' => ')[1];
}
