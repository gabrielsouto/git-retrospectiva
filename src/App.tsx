import { AnimatePresence, motion } from 'motion/react';
import { useMemo, useRef, useState } from 'react';
import { AccountLoading, AccountPick } from './components/Account';
import { accountIdentity, fetchAccount, openAccount, parseAccountInput, type GhAccount, type GhRepo, type RepoStatus } from './git/github';
import { demoRepo } from './git/demo';
import {
  DEFAULT_CORS_PROXY,
  filesFromInput,
  normalizeRepoUrl,
  GIT_LOG_COMMAND,
  openRepo,
  parseGitLog,
  pickDirectory,
  supportsDirectoryPicker,
  type Progress,
} from './git/loadRepo';
import type { Repo } from './git/types';
import { StoryPlayer } from './components/StoryPlayer';
import { fmt, plural } from './components/format';
import { authorsOf, availableYears, computeStats, selectCommits, type Filters, type Period, type Stats } from './stats/compute';
import { buildSlides } from './slides/slides';

type Screen =
  | { kind: 'home'; error?: string }
  | { kind: 'paste' }
  | { kind: 'loading'; progress: Progress }
  | { kind: 'account'; account: GhAccount; repos: GhRepo[]; corsProxy: string }
  | { kind: 'account-loading'; account: GhAccount; repos: GhRepo[]; statuses: RepoStatus[]; stopping: boolean }
  | { kind: 'setup'; repo: Repo }
  | { kind: 'story'; stats: Stats; repo: Repo };

export function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'home' });
  const fileInput = useRef<HTMLInputElement>(null);
  const stopRef = useRef(false);
  const current = useRef<Repo | null>(null);

  const goHome = (error?: string) => {
    current.current?.dispose?.();
    current.current = null;
    setScreen({ kind: 'home', error });
  };

  const load = async (fn: () => Promise<Repo>) => {
    current.current?.dispose?.();
    current.current = null;
    setScreen({ kind: 'loading', progress: { label: 'Abrindo o repositório', done: 0, total: 0 } });
    try {
      const repo = await fn();
      current.current = repo;
      if (!repo.commits.length) throw new Error('Esse repositório ainda não tem commits.');
      setScreen({ kind: 'setup', repo });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return goHome();
      goHome(e instanceof Error ? e.message : String(e));
    }
  };

  const onAccount = async (login: string, corsProxy: string) => {
    setScreen({ kind: 'loading', progress: { label: `Buscando os repositórios de ${login}`, done: 0, total: 0 } });
    try {
      const { account, repos } = await fetchAccount(login);
      setScreen({ kind: 'account', account, repos, corsProxy });
    } catch (e) {
      goHome(e instanceof Error ? e.message : String(e));
    }
  };

  const loadAccount = async (account: GhAccount, repos: GhRepo[], corsProxy: string) => {
    current.current?.dispose?.();
    current.current = null;
    stopRef.current = false;
    const statuses: RepoStatus[] = repos.map(() => ({ state: 'waiting' }));
    let stopping = false;
    const show = () => setScreen({ kind: 'account-loading', account, repos, statuses: [...statuses], stopping });
    show();
    try {
      const repo = await openAccount(
        account,
        repos,
        corsProxy,
        (i, st) => {
          statuses[i] = st;
          stopping = stopRef.current;
          show();
        },
        () => stopRef.current,
      );
      current.current = repo;
      setScreen({ kind: 'setup', repo });
    } catch (e) {
      goHome(e instanceof Error ? e.message : String(e));
    }
  };

  const onPick = () => {
    if (!supportsDirectoryPicker) return fileInput.current?.click();
    pickDirectory().then(
      (handle) =>
        load(() =>
          openRepo({ kind: 'handle', handle }, (progress) => setScreen({ kind: 'loading', progress })),
        ),
      (e) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) setScreen({ kind: 'home', error: String(e) });
      },
    );
  };

  const onUrl = (input: string, corsProxy: string) => {
    const login = parseAccountInput(input);
    if (login) return onAccount(login, corsProxy);
    const url = normalizeRepoUrl(input);
    if (!url)
      return setScreen({
        kind: 'home',
        error: 'Não reconheci esse endereço. Use um usuário (dono), dono/repositório ou https://github.com/dono/repositório.',
      });
    load(() => openRepo({ kind: 'url', url, corsProxy }, (progress) => setScreen({ kind: 'loading', progress })));
  };

  const onFiles = (list: FileList | null) => {
    if (!list?.length) return;
    const files = filesFromInput(list);
    load(() => openRepo({ kind: 'files', files }, (progress) => setScreen({ kind: 'loading', progress })));
  };

  const start = async (repo: Repo, filters: Filters, authorName?: string) => {
    const selected = selectCommits(repo.commits, filters).filter((c) => c.parents <= 1);
    setScreen({ kind: 'loading', progress: { label: 'Analisando as mudanças', done: 0, total: selected.length } });
    try {
      await repo.loadDiffs(selected, (done, total, label) =>
        setScreen({ kind: 'loading', progress: { label: label ?? 'Analisando as mudanças', done, total } }),
      );
      setScreen({ kind: 'story', repo, stats: computeStats(repo.name, repo.commits, filters, authorName) });
    } catch (e) {
      goHome(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <input
        ref={fileInput}
        type="file"
        hidden
        // @ts-expect-error non-standard but widely supported
        webkitdirectory=""
        multiple
        onChange={(e) => onFiles(e.target.files)}
      />
      <AnimatePresence mode="wait">
        {screen.kind === 'home' && (
          <Home key="home" error={screen.error} onPick={onPick} onUrl={onUrl} onPaste={() => setScreen({ kind: 'paste' })} onDemo={() => load(async () => demoRepo())} />
        )}
        {screen.kind === 'paste' && (
          <Paste
            key="paste"
            onBack={() => setScreen({ kind: 'home' })}
            onSubmit={(text, name) => load(async () => parseGitLog(text, name))}
          />
        )}
        {screen.kind === 'loading' && <Loading key="loading" progress={screen.progress} />}
        {screen.kind === 'account' && (
          <AccountPick
            key="account"
            account={screen.account}
            repos={screen.repos}
            onBack={() => goHome()}
            onStart={(repos) => loadAccount(screen.account, repos, screen.corsProxy)}
          />
        )}
        {screen.kind === 'account-loading' && (
          <AccountLoading
            key="account-loading"
            account={screen.account}
            repos={screen.repos}
            statuses={screen.statuses}
            stopping={screen.stopping}
            onStop={() => {
              stopRef.current = true;
              setScreen({ ...screen, stopping: true });
            }}
          />
        )}
        {screen.kind === 'setup' && <Setup key="setup" repo={screen.repo} onStart={start} onBack={() => goHome()} />}
      </AnimatePresence>
      {screen.kind === 'story' && (
        <StoryPlayer
          slides={buildSlides(screen.stats)}
          videoName={`retrospectiva-${screen.stats.repoName}-${screen.stats.periodLabel.replace(/\s+/g, '-')}`}
          onExit={() => setScreen({ kind: 'setup', repo: screen.repo })} />
      )}
    </>
  );
}

const page = {
  initial: { opacity: 0, y: 16 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -16 },
  transition: { duration: 0.35 },
};

const PROXY_KEY = 'git-retrospectiva:cors-proxy';

function readProxy() {
  try {
    return localStorage.getItem(PROXY_KEY) ?? DEFAULT_CORS_PROXY;
  } catch {
    return DEFAULT_CORS_PROXY;
  }
}

function Home({
  error,
  onPick,
  onUrl,
  onPaste,
  onDemo,
}: {
  error?: string;
  onPick: () => void;
  onUrl: (url: string, corsProxy: string) => void;
  onPaste: () => void;
  onDemo: () => void;
}) {
  const [url, setUrl] = useState('');
  const [proxy, setProxy] = useState(readProxy);
  const submitUrl = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      localStorage.setItem(PROXY_KEY, proxy);
    } catch {
      // Remembering the proxy is a convenience only.
    }
    onUrl(url, proxy.trim());
  };
  return (
    <motion.main className="home" {...page}>
      <div className="home-glow" aria-hidden />
      <motion.p className="kicker" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.1 }}>
        O seu ano em commits
      </motion.p>
      <h1 className="title">
        {'Git Retrospectiva'.split('').map((ch, i) => (
          <motion.span
            key={i}
            initial={{ opacity: 0, y: 40, rotate: 8 }}
            animate={{ opacity: 1, y: 0, rotate: 0 }}
            transition={{ delay: 0.15 + i * 0.03, type: 'spring', stiffness: 200, damping: 16 }}
          >
            {ch === ' ' ? ' ' : ch}
          </motion.span>
        ))}
      </h1>
      <p className="lead">
        Escolha a pasta de um repositório na sua máquina, cole o endereço de um repositório público do GitHub ou digite um
        usuário para juntar todos os repositórios da conta, e assista a uma retrospectiva animada no estilo Wrapped. Tudo é
        processado no seu navegador.
      </p>
      <form className="url-form" onSubmit={submitUrl}>
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="usuário ou dono/repositório"
          aria-label="Usuário ou endereço do repositório no GitHub"
          spellCheck={false}
          autoCapitalize="off"
        />
        <button className="btn primary" disabled={!url.trim()}>
          Abrir
        </button>
      </form>
      <details className="proxy">
        <summary>Proxy CORS</summary>
        <p>
          O GitHub não permite que o navegador baixe repositórios direto, então o download passa por um proxy. O padrão é o
          proxy público do isomorphic-git; você pode usar o seu.
        </p>
        <input value={proxy} onChange={(e) => setProxy(e.target.value)} aria-label="Endereço do proxy CORS" spellCheck={false} />
      </details>
      <div className="actions">
        <button className="btn" onClick={onPick}>
          Escolher pasta local
        </button>
        <button className="btn" onClick={onPaste}>
          Colar saída do git log
        </button>
        <button className="btn ghost" onClick={onDemo}>
          Ver demonstração
        </button>
      </div>
      {error && (
        <motion.p className="error" role="alert" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
          {error}
        </motion.p>
      )}
      <p className="fine">
        {supportsDirectoryPicker
          ? 'Na pasta local, selecione a raiz do projeto (a que contém a pasta .git).'
          : 'Na pasta local, o navegador vai pedir para "enviar" a pasta, mas os arquivos são lidos só aqui.'}
      </p>
      <a className="source-link" href="https://github.com/gabrielsouto/git-retrospectiva" target="_blank" rel="noreferrer">
        Código-fonte no GitHub
      </a>
    </motion.main>
  );
}

function Paste({ onBack, onSubmit }: { onBack: () => void; onSubmit: (text: string, name: string) => void }) {
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [copied, setCopied] = useState(false);
  return (
    <motion.main className="panel" {...page}>
      <h2>Colar o histórico</h2>
      <p>Rode este comando na pasta do repositório e cole a saída abaixo. Útil para repositórios muito grandes.</p>
      <div className="code">
        <code>{GIT_LOG_COMMAND} &gt; historico.txt</code>
        <button
          className="btn small"
          onClick={() => navigator.clipboard.writeText(`${GIT_LOG_COMMAND} > historico.txt`).then(() => setCopied(true))}
        >
          {copied ? 'Copiado' : 'Copiar'}
        </button>
      </div>
      <label className="field">
        <span>Nome do repositório</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="meu-projeto" />
      </label>
      <label className="field">
        <span>Saída do comando (ou arraste o arquivo historico.txt aqui)</span>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            e.dataTransfer.files[0]?.text().then(setText);
          }}
          rows={10}
          spellCheck={false}
          placeholder="@@@a1b2c3...|...|Ana|ana@exemplo.dev|2026-03-01T10:00:00-03:00|feat: primeira versão"
        />
      </label>
      <div className="actions">
        <button className="btn ghost" onClick={onBack}>
          Voltar
        </button>
        <button className="btn primary" disabled={!text.trim()} onClick={() => onSubmit(text, name.trim() || 'repositório')}>
          Analisar
        </button>
      </div>
    </motion.main>
  );
}

function Loading({ progress }: { progress: Progress }) {
  const ratio = progress.total ? progress.done / progress.total : null;
  return (
    <motion.main className="loading" {...page}>
      <div className="spinner" aria-hidden>
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            animate={{ scale: [1, 1.6, 1], opacity: [0.4, 1, 0.4] }}
            transition={{ repeat: Infinity, duration: 1, delay: i * 0.15 }}
          />
        ))}
      </div>
      <p>{progress.label}…</p>
      {ratio !== null ? (
        <div className="progress" role="progressbar" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
          <div style={{ width: `${ratio * 100}%` }} />
        </div>
      ) : (
        progress.done > 0 && <small>{fmt(progress.done)}</small>
      )}
    </motion.main>
  );
}

/** "Ana", "Ana e Bruno", "Ana, Bruno e Carla", "Ana, Bruno e mais 3". */
function joinNames(names: string[]) {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length <= 3) return `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}`;
  return `${names.slice(0, 2).join(', ')} e mais ${names.length - 2}`;
}

function Setup({ repo, onStart, onBack }: { repo: Repo; onStart: (repo: Repo, f: Filters, authorName?: string) => void; onBack: () => void }) {
  const years = useMemo(() => availableYears(repo.commits), [repo]);
  const authors = useMemo(() => authorsOf(repo.commits), [repo]);
  const account = repo.account;
  // Every email the account owner committed with, so "só @login" counts all of them.
  const mine = useMemo(() => (account && !account.isOrg ? accountIdentity(account, authors) : []), [account, authors]);
  const allEmails = useMemo(() => authors.map((a) => a.email), [authors]);
  const [periodKey, setPeriodKey] = useState(() => String(years[0] ?? 'all'));
  const [picked, setPicked] = useState<Set<string>>(() => new Set(mine.length ? mine : allEmails));
  const [query, setQuery] = useState('');

  const period: Period =
    periodKey === 'all' ? { kind: 'all' } : periodKey === 'last12' ? { kind: 'last12' } : { kind: 'year', year: Number(periodKey) };
  const everyone = picked.size === authors.length;
  const filters: Filters = everyone ? { period, email: null } : { period, email: null, emails: [...picked] };
  const count = picked.size ? selectCommits(repo.commits, filters).length : 0;
  const isMine = mine.length > 0 && picked.size === mine.length && mine.every((e) => picked.has(e));
  const names = [...new Set(authors.filter((a) => picked.has(a.email)).map((a) => a.name.trim()))];
  const authorName = isMine ? account?.name || account?.login : joinNames(names);

  // Commits per author in the chosen period, so the list matches the count below.
  const inPeriod = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of selectCommits(repo.commits, { period, email: null })) m.set(c.email, (m.get(c.email) ?? 0) + 1);
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, periodKey]);
  const q = query.trim().toLowerCase();
  const shown = authors.filter((a) => !q || a.name.toLowerCase().includes(q) || a.email.includes(q));

  const toggle = (email: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(email)) next.delete(email);
      else next.add(email);
      return next;
    });

  return (
    <motion.main className="panel" {...page}>
      <p className="kicker">{account ? (account.isOrg ? 'Organização carregada' : 'Conta carregada') : 'Repositório carregado'}</p>
      <h2>{account ? account.name || account.login : repo.name}</h2>
      <p>
        {fmt(repo.commits.length)} commits de {fmt(authors.length)} {authors.length === 1 ? 'pessoa' : 'pessoas'}
        {account ? ` em ${account.repos.length === 1 ? '1 repositório' : `${fmt(account.repos.length)} repositórios`}` : ''}.
      </p>
      {account && account.failed.length > 0 && (
        <details className="failed">
          <summary>
            {account.failed.length === 1 ? '1 repositório ficou de fora' : `${account.failed.length} repositórios ficaram de fora`}
          </summary>
          <ul>
            {account.failed.map((f) => (
              <li key={f.name}>
                <strong>{f.name}</strong>: {f.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
      <label className="field">
        <span>Período</span>
        <select value={periodKey} onChange={(e) => setPeriodKey(e.target.value)}>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
          <option value="last12">Últimos 12 meses</option>
          <option value="all">Todo o histórico</option>
        </select>
      </label>
      <div className="field">
        <span>De quem é a retrospectiva? Marque uma ou mais pessoas.</span>
        <div className="author-tools">
          {mine.length > 0 && (
            <button type="button" className={`chip ${isMine ? 'on' : ''}`} onClick={() => setPicked(new Set(mine))}>
              Só @{account!.login}
            </button>
          )}
          <button type="button" className={`chip ${everyone ? 'on' : ''}`} onClick={() => setPicked(new Set(allEmails))}>
            {account ? 'Todo mundo' : 'Todo o time'}
          </button>
          <button type="button" className={`chip ${picked.size === 0 ? 'on' : ''}`} onClick={() => setPicked(new Set())}>
            Ninguém
          </button>
          {authors.length > 8 && (
            <input
              className="author-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filtrar por nome ou email"
              aria-label="Filtrar autores"
              spellCheck={false}
            />
          )}
        </div>
        <ul className="repo-list authors">
          {shown.map((a) => (
            <li key={a.email}>
              <label>
                <input type="checkbox" checked={picked.has(a.email)} onChange={() => toggle(a.email)} />
                <span className="repo-main">
                  <strong>{a.name}</strong>
                  <small>{a.email}</small>
                </span>
                <span className="repo-tags">
                  <span>{plural(inPeriod.get(a.email) ?? 0, 'commit', 'commits')}</span>
                </span>
              </label>
            </li>
          ))}
          {!shown.length && <li className="empty">Ninguém com esse nome ou email.</li>}
        </ul>
      </div>
      <p className="fine">
        {!picked.size
          ? 'Marque ao menos uma pessoa.'
          : count
            ? `${fmt(count)} commits nesse recorte${everyone ? '' : `, de ${authorName}`}.`
            : 'Nenhum commit nesse recorte.'}
      </p>
      <div className="actions">
        <button className="btn ghost" onClick={onBack}>
          {account ? 'Trocar conta' : 'Trocar repositório'}
        </button>
        <button className="btn primary" disabled={!count} onClick={() => onStart(repo, filters, everyone ? undefined : authorName)}>
          Começar a retrospectiva
        </button>
      </div>
    </motion.main>
  );
}
