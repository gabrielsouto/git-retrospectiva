import { motion } from 'motion/react';
import { useMemo, useState } from 'react';
import { LARGE_REPO_KB, type GhAccount, type GhRepo, type RepoStatus } from '../git/github';
import { fmt, plural } from './format';

const page = {
  initial: { opacity: 0, y: 16 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -16 },
  transition: { duration: 0.35 },
};

export function fmtSize(kb: number) {
  if (kb < 1024) return `${fmt(Math.max(1, kb))} KB`;
  const mb = kb / 1024;
  return mb < 1024 ? `${mb < 10 ? mb.toFixed(1).replace('.', ',') : fmt(Math.round(mb))} MB` : `${(mb / 1024).toFixed(1).replace('.', ',')} GB`;
}

function since(iso: string | null) {
  if (!iso) return 'sem push';
  return new Date(iso).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' }).replace('.', '');
}

/** Starts with the repositories most people want: their own, with history, not huge. */
function defaultPick(r: GhRepo) {
  return !r.fork && r.sizeKb > 0 && r.sizeKb <= LARGE_REPO_KB;
}

export function AccountPick({
  account,
  repos,
  onBack,
  onStart,
}: {
  account: GhAccount;
  repos: GhRepo[];
  onBack: () => void;
  onStart: (repos: GhRepo[]) => void;
}) {
  const [showForks, setShowForks] = useState(false);
  const [showArchived, setShowArchived] = useState(true);
  const [sinceYear, setSinceYear] = useState('any');
  const [picked, setPicked] = useState(() => new Set(repos.filter(defaultPick).map((r) => r.fullName)));

  const years = useMemo(() => {
    const ys = new Set(repos.map((r) => (r.pushedAt ? Number(r.pushedAt.slice(0, 4)) : 0)).filter(Boolean));
    return [...ys].sort((a, b) => b - a);
  }, [repos]);

  const visible = repos.filter(
    (r) => (showForks || !r.fork) && (showArchived || !r.archived) && (sinceYear === 'any' || (r.pushedAt ?? '') >= `${sinceYear}-01-01`),
  );
  const chosen = visible.filter((r) => picked.has(r.fullName) && r.sizeKb > 0);
  const totalKb = chosen.reduce((n, r) => n + r.sizeKb, 0);
  const forks = repos.filter((r) => r.fork).length;
  const archived = repos.filter((r) => r.archived && (showForks || !r.fork)).length;

  const toggle = (r: GhRepo) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(r.fullName)) next.delete(r.fullName);
      else next.add(r.fullName);
      return next;
    });
  const setAll = (on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      for (const r of visible) if (r.sizeKb > 0) (on ? next.add(r.fullName) : next.delete(r.fullName));
      return next;
    });

  return (
    <motion.main className="panel account" {...page}>
      <div className="account-head">
        <img src={account.avatarUrl} alt="" width={64} height={64} />
        <div>
          <p className="kicker">{account.isOrg ? 'Organização no GitHub' : 'Conta no GitHub'}</p>
          <h2>{account.name || account.login}</h2>
          <p>
            @{account.login} · {plural(repos.length, 'repositório público', 'repositórios públicos')}
          </p>
        </div>
      </div>

      {repos.length === 0 ? (
        <p className="fine">Essa conta não tem repositórios públicos.</p>
      ) : (
        <>
          <div className="account-filters">
            <label className="field inline">
              <span>Com atividade desde</span>
              <select value={sinceYear} onChange={(e) => setSinceYear(e.target.value)}>
                <option value="any">qualquer época</option>
                {years.map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </label>
            {forks > 0 && (
              <label className="check">
                <input type="checkbox" checked={showForks} onChange={(e) => setShowForks(e.target.checked)} />
                Mostrar {plural(forks, 'fork', 'forks')}
              </label>
            )}
            {archived > 0 && (
              <label className="check">
                <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
                Incluir {plural(archived, 'arquivado', 'arquivados')}
              </label>
            )}
            <span className="account-bulk">
              <button className="link" onClick={() => setAll(true)}>
                Marcar todos
              </button>
              <button className="link" onClick={() => setAll(false)}>
                Desmarcar todos
              </button>
            </span>
          </div>

          <ul className="repo-list">
            {visible.map((r) => {
              const empty = r.sizeKb === 0;
              return (
                <li key={r.fullName} className={empty ? 'disabled' : ''}>
                  <label>
                    <input type="checkbox" checked={!empty && picked.has(r.fullName)} disabled={empty} onChange={() => toggle(r)} />
                    <span className="repo-main">
                      <strong>{r.name}</strong>
                      {r.description && <small>{r.description}</small>}
                    </span>
                    <span className="repo-tags">
                      {r.fork && <em>fork</em>}
                      {r.archived && <em>arquivado</em>}
                      {r.sizeKb > LARGE_REPO_KB && <em className="warn">grande</em>}
                      {empty ? <em>vazio</em> : <span>{fmtSize(r.sizeKb)}</span>}
                      <span>{since(r.pushedAt)}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <p className="fine">
            {chosen.length
              ? `${plural(chosen.length, 'repositório', 'repositórios')}, cerca de ${fmtSize(totalKb)} para baixar.`
              : 'Escolha ao menos um repositório.'}
            {totalKb > 300 * 1024 && ' É bastante coisa: o download pelo proxy pode demorar e usar muita memória.'}
            {' '}Forks ficam de fora por padrão porque trazem o histórico de outros projetos.
          </p>
        </>
      )}
      <div className="actions">
        <button className="btn ghost" onClick={onBack}>
          Voltar
        </button>
        <button className="btn primary" disabled={!chosen.length} onClick={() => onStart(chosen)}>
          Baixar {chosen.length > 1 ? `os ${chosen.length}` : ''}
        </button>
      </div>
    </motion.main>
  );
}

export function AccountLoading({
  account,
  repos,
  statuses,
  stopping,
  onStop,
}: {
  account: GhAccount;
  repos: GhRepo[];
  statuses: RepoStatus[];
  stopping: boolean;
  onStop: () => void;
}) {
  const finished = statuses.filter((s) => s.state === 'done' || s.state === 'failed' || s.state === 'skipped').length;
  const current = statuses.findIndex((s) => s.state === 'loading');
  const cur = current >= 0 ? statuses[current] : null;
  const sub = cur?.state === 'loading' && cur.progress.total ? cur.progress.done / cur.progress.total : 0;
  const ratio = repos.length ? (finished + sub) / repos.length : 0;
  const done = statuses.filter((s) => s.state === 'done').length;
  return (
    <motion.main className="panel account" {...page}>
      <p className="kicker">@{account.login}</p>
      <h2>
        Baixando {Math.min(finished + 1, repos.length)} de {repos.length}
      </h2>
      <div className="progress" role="progressbar" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${ratio * 100}%` }} />
      </div>
      <ul className="repo-list status">
        {repos.map((r, i) => {
          const s = statuses[i] ?? { state: 'waiting' };
          return (
            <motion.li
              key={r.fullName}
              className={`st-${s.state}`}
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: Math.min(i, 20) * 0.03 }}
            >
              <span className="repo-icon" aria-hidden>
                {s.state === 'done' ? '✓' : s.state === 'failed' ? '✕' : s.state === 'loading' ? <span className="mini-spin" /> : '·'}
              </span>
              <span className="repo-main">
                <strong>{r.name}</strong>
                <small>
                  {s.state === 'loading'
                    ? `${s.progress.label}${s.progress.total ? ` · ${Math.round((s.progress.done / s.progress.total) * 100)}%` : ''}`
                    : s.state === 'done'
                      ? plural(s.commits, 'commit', 'commits')
                      : s.state === 'failed'
                        ? s.reason
                        : s.state === 'skipped'
                          ? 'ficou de fora'
                          : fmtSize(r.sizeKb)}
                </small>
              </span>
            </motion.li>
          );
        })}
      </ul>
      <div className="actions">
        <button className="btn" onClick={onStop} disabled={stopping || done === 0}>
          {stopping ? 'Terminando o atual…' : 'Parar e usar os já baixados'}
        </button>
      </div>
    </motion.main>
  );
}
