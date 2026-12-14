import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Cloud,
  Download,
  File as FileIcon,
  Folder,
  HardDrive,
  Pencil,
  Plug,
  RefreshCw,
  Server,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { openExternalUrl } from '../../lib/bridge';
import { ApiRequestError } from '../../lib/api';
import {
  SOURCE_FIELDS,
  checkProjectSource,
  connectProjectSource,
  deleteSourceFile,
  disconnectProjectSource,
  joinPath,
  listProjectSources,
  listSourceFiles,
  moveSourceFile,
  pathCrumbs,
  putSourceFile,
  sourceFileLink,
  type ConnectableKind,
  type ProjectFileSource,
  type SourceListing,
} from '../../lib/projectSources';

const KIND_LOOK: Record<string, { icon: React.ReactNode; en: string; ru: string }> = {
  imperal: { icon: <Cloud className="h-4 w-4" />, en: 'Imperal cloud', ru: 'Облако Imperal' },
  s3: { icon: <HardDrive className="h-4 w-4" />, en: 'S3 storage', ru: 'Хранилище S3' },
  webdav: { icon: <Cloud className="h-4 w-4" />, en: 'WebDAV / Nextcloud', ru: 'WebDAV / Nextcloud' },
  sftp: { icon: <Server className="h-4 w-4" />, en: 'Server folder (SFTP)', ru: 'Папка на сервере (SFTP)' },
};

function errText(err: unknown): string {
  // the built-in cloud storage is not browsable through the storages' door yet (gateway): say so plainly
  if (err instanceof ApiRequestError && err.errorCode === 'source_not_found') {
    // one language, the person's (owner 12-14: the message was written in two at once)
    return document.documentElement.lang?.toLowerCase().startsWith('ru')
      ? 'Файлы этого хранилища пока не открываются - обновление уже в работе.'
      : 'Files in this storage cannot be opened yet - the update for it is on its way.';
  }
  if (err instanceof ApiRequestError) return err.detail || err.message;
  return err instanceof Error ? err.message : String(err);
}

function sizeText(n?: number): string {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** The connect form: kind -> its fields -> read-only or read-and-write -> the gateway checks it before saving. */
const ConnectStorageDialog: React.FC<{
  isRu: boolean;
  projectName: string;
  onClose: () => void;
  onConnect: (input: Parameters<typeof connectProjectSource>[1]) => Promise<void>;
}> = ({ isRu, projectName, onClose, onConnect }) => {
  const [kind, setKind] = useState<ConnectableKind>('s3');
  const [label, setLabel] = useState('');
  const [rights, setRights] = useState<'read' | 'read_write'>('read');
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fields = SOURCE_FIELDS[kind];
  const missing = fields.some((f) => f.required && !(values[f.key] || '').trim());

  const submit = async () => {
    setBusy(true);
    setError(null);
    const config: Record<string, string | number> = {};
    const secretPart: Record<string, string> = {};
    for (const f of fields) {
      const v = (values[f.key] || '').trim();
      if (!v) continue;
      if (f.secret) secretPart[f.key] = v;
      else config[f.key] = f.key === 'port' ? Number(v) || 22 : v;
    }
    try {
      await onConnect({ kind, label: label.trim() || KIND_LOOK[kind][isRu ? 'ru' : 'en'], rights, config, credential: secretPart });
      setValues({});
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-lg rounded-2xl border border-hair bg-panel shadow-2xl p-5 flex flex-col gap-3 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-base font-semibold text-body">
              {isRu ? `Подключить хранилище к проекту «${projectName}»` : `Connect a storage to “${projectName}”`}
            </div>
            <div className="text-xs text-muted mt-0.5">
              {isRu
                ? 'Ключи уходят один раз в защищённое хранилище Imperal и больше не показываются ни на одном устройстве. Перед сохранением шлюз проверит доступ.'
                : "Keys go once to Imperal's protected vault and are never shown on any device again. The gateway checks access before saving."}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label={isRu ? 'Закрыть' : 'Close'} className="p-1 rounded text-muted hover:text-body">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(['s3', 'webdav', 'sftp'] as ConnectableKind[]).map((k) => (
            <button
              key={k}
              type="button"
              data-testid={`connect-kind-${k}`}
              onClick={() => {
                setKind(k);
                setValues({});
                setError(null);
              }}
              className={`flex flex-col items-center gap-1 rounded-xl border px-2 py-2.5 text-xs transition-colors ${
                kind === k ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/10 text-body font-semibold' : 'border-hair text-muted hover:text-body'
              }`}
            >
              {KIND_LOOK[k].icon}
              {KIND_LOOK[k][isRu ? 'ru' : 'en']}
            </button>
          ))}
        </div>

        <label className="flex flex-col gap-1 text-xs text-muted">
          {isRu ? 'Название в проекте' : 'Name in the project'}
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={KIND_LOOK[kind][isRu ? 'ru' : 'en']}
            className="rounded-lg border border-hair bg-app px-2.5 py-1.5 text-sm text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
          />
        </label>

        {fields.map((f) => (
          <label key={f.key} className="flex flex-col gap-1 text-xs text-muted">
            <span>
              {isRu ? f.labelRu : f.labelEn}
              {f.required && <span className="text-red-400"> *</span>}
              {f.secret && <span className="ml-1 text-2xs text-subtle">{isRu ? '· уйдёт только в хранилище ключей' : '· goes to the key vault only'}</span>}
            </span>
            {f.multiline ? (
              <textarea
                rows={4}
                value={values[f.key] || ''}
                onChange={(e) => setValues((p) => ({ ...p, [f.key]: e.target.value }))}
                autoComplete="off"
                spellCheck={false}
                className="rounded-lg border border-hair bg-app px-2.5 py-1.5 text-xs font-mono text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
              />
            ) : (
              <input
                type={f.secret ? 'password' : 'text'}
                value={values[f.key] || ''}
                onChange={(e) => setValues((p) => ({ ...p, [f.key]: e.target.value }))}
                placeholder={f.placeholder}
                autoComplete="off"
                spellCheck={false}
                className="rounded-lg border border-hair bg-app px-2.5 py-1.5 text-sm text-body focus:outline-none focus:border-[var(--imp-color-primary)]"
              />
            )}
          </label>
        ))}

        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">{isRu ? 'Что можно делать с файлами' : 'What may be done with the files'}</span>
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                ['read', isRu ? 'Только смотреть и скачивать' : 'Only view and download'],
                ['read_write', isRu ? 'Смотреть, загружать и менять' : 'View, upload and change'],
              ] as const
            ).map(([r, text]) => (
              <button
                key={r}
                type="button"
                onClick={() => setRights(r)}
                className={`rounded-lg border px-2.5 py-2 text-xs text-left ${
                  rights === r ? 'border-[var(--imp-color-primary)] bg-[var(--imp-color-primary)]/10 text-body font-semibold' : 'border-hair text-muted'
                }`}
              >
                {text}
              </button>
            ))}
          </div>
          <span className="text-xs text-subtle">
            {isRu
              ? 'Агенты проекта по умолчанию только смотрят; менять файлы может только агент, которому ты дал право «редактирует».'
              : 'Project agents only view by default; only an agent you gave the "edit" right can change files.'}
          </span>
        </div>

        {error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-body">{error}</div>}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-hair px-3 py-1.5 text-xs text-muted hover:text-body">
            {isRu ? 'Отмена' : 'Cancel'}
          </button>
          <button
            type="button"
            data-testid="connect-storage-submit"
            disabled={missing || busy}
            onClick={() => void submit()}
            className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-[var(--imp-color-text-on-primary)] disabled:opacity-50"
          >
            {busy ? (isRu ? 'Проверяю доступ…' : 'Checking access…') : isRu ? 'Проверить и подключить' : 'Check and connect'}
          </button>
        </div>
      </div>
    </div>
  );
};

/**
 * The project's files (spec 10b): its sources on the left (Imperal files + connected storages), the chosen
 * source's folders and files on the right, all through the gateway's file bus.
 */
export const ProjectFiles: React.FC<{ projectId: string; projectName: string; isRu: boolean; disabled?: boolean }> = ({
  projectId,
  projectName,
  isRu,
  disabled,
}) => {
  const [sources, setSources] = useState<ProjectFileSource[] | null | undefined>(undefined);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [path, setPath] = useState('/');
  const [listing, setListing] = useState<SourceListing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const active = sources?.find((s) => s.id === activeId) ?? null;
  const canWrite = active?.rights === 'read_write';

  const loadSources = useCallback(async () => {
    try {
      const list = await listProjectSources(projectId);
      setSources(list);
      setSourcesError(null);
      if (list && list.length && !list.some((s) => s.id === activeId)) setActiveId(list[0].id);
    } catch (err) {
      setSourcesError(errText(err));
      setSources([]);
    }
  }, [projectId, activeId]);

  const loadListing = useCallback(async () => {
    if (!active) return;
    setBusy(true);
    try {
      setListing(await listSourceFiles(projectId, active.id, path));
      setError(null);
    } catch (err) {
      setListing(null);
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }, [projectId, active, path]);

  useEffect(() => {
    void loadSources();
  }, [loadSources]);
  useEffect(() => {
    void loadListing();
  }, [loadListing]);

  const upload = async (files: FileList | File[]) => {
    if (!active || !canWrite) return;
    setBusy(true);
    setError(null);
    try {
      for (const f of Array.from(files)) await putSourceFile(projectId, active.id, joinPath(path, f.name), f);
      await loadListing();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await loadListing();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  if (sources === null) {
    return (
      <div className="p-6 text-sm text-muted">
        {isRu
          ? 'Файлы проекта и подключение хранилищ появятся здесь после обновления шлюза.'
          : 'Project files and storage connections will appear here after the gateway update.'}
      </div>
    );
  }

  return (
    <div data-testid="project-files" className="flex-1 min-h-0 flex">
      <aside className="w-60 shrink-0 border-r border-hair p-3 flex flex-col gap-1.5 overflow-y-auto">
        <div className="px-1 text-2xs font-semibold uppercase tracking-wider text-subtle">
          {isRu ? 'Где лежат файлы проекта' : 'Where the project files are'}
        </div>
        {sourcesError && <div className="text-xs text-red-400 px-1">{sourcesError}</div>}
        {(sources || []).map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => {
              setActiveId(s.id);
              setPath('/');
            }}
            className={`w-full text-left rounded-xl border px-2.5 py-2 transition-colors ${
              s.id === activeId ? 'border-[var(--imp-color-primary)]/45 bg-[var(--imp-color-primary)]/10' : 'border-hair bg-app/70 hover:bg-card'
            }`}
          >
            <div className="flex items-center gap-2 text-xs font-medium text-body">
              <span className="text-primary">{KIND_LOOK[s.kind]?.icon ?? <HardDrive className="h-4 w-4" />}</span>
              <span className="truncate flex-1">{s.kind === 'imperal' ? KIND_LOOK.imperal[isRu ? 'ru' : 'en'] : s.label}</span>
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${s.status === 'ok' ? 'bg-emerald-400' : s.status === 'failed' ? 'bg-red-400' : 'bg-amber-400'}`}
                title={
                  s.status === 'ok'
                    ? isRu ? 'Доступ проверен' : 'Access checked'
                    : s.status === 'failed'
                      ? isRu ? 'Нет доступа - проверь подключение' : 'No access - check the connection'
                      : isRu ? 'Ещё не проверено' : 'Not checked yet'
                }
              />
            </div>
            <div className="text-2xs text-muted mt-0.5">
              {s.rights === 'read_write' ? (isRu ? 'смотреть и менять' : 'view and change') : isRu ? 'только смотреть' : 'view only'}
            </div>
          </button>
        ))}
        <button
          type="button"
          data-testid="connect-storage-btn"
          disabled={disabled}
          onClick={() => setConnectOpen(true)}
          title={disabled ? (isRu ? 'Сначала проект должен попасть в облако' : 'The project must reach the cloud first') : undefined}
          className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-dashed border-hair px-2.5 py-2 text-xs text-muted hover:text-body hover:border-[var(--imp-color-primary)]/50 disabled:opacity-50"
        >
          <Plug className="h-3.5 w-3.5" />
          {isRu ? 'Подключить хранилище к этому проекту' : 'Connect a storage to this project'}
        </button>
      </aside>

      <section
        className={`flex-1 min-w-0 flex flex-col ${dragOver ? 'ring-2 ring-inset ring-[var(--imp-color-primary)]' : ''}`}
        onDragOver={(e) => {
          if (!canWrite) return;
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (e.dataTransfer.files.length) void upload(e.dataTransfer.files);
        }}
      >
        {!active ? (
          <div className="p-6 text-sm text-muted">{isRu ? 'Выбери, где лежат файлы, слева.' : 'Choose where the files are, on the left.'}</div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-hair">
              <div className="flex items-center gap-0.5 text-xs min-w-0 overflow-x-auto">
                {pathCrumbs(path).map((c, i) => (
                  <React.Fragment key={c.path}>
                    {i > 0 && <ChevronRight className="h-3 w-3 text-subtle shrink-0" />}
                    <button type="button" onClick={() => setPath(c.path)} className="px-1 py-0.5 rounded hover:bg-card text-body truncate">
                      {c.name === '/' ? active.label : c.name}
                    </button>
                  </React.Fragment>
                ))}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {active.can_manage && active.kind !== 'imperal' && (
                  <>
                    <button
                      type="button"
                      onClick={() => void act(async () => { await checkProjectSource(projectId, active.id); await loadSources(); })}
                      className="rounded-lg border border-hair px-2 py-1 text-xs text-muted hover:text-body"
                      title={isRu ? 'Проверить доступ к этому хранилищу ещё раз' : 'Check access to this storage again'}
                    >
                      {isRu ? 'Проверить доступ' : 'Check access'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const ok = window.confirm(
                          isRu
                            ? `Отключить «${active.label}» от проекта? Ключи будут удалены, доступ пропадёт у всех сразу. Сами файлы в хранилище останутся.`
                            : `Disconnect “${active.label}” from the project? Its keys are deleted and access ends for everyone at once. The files in the storage stay.`
                        );
                        if (ok) void act(async () => { await disconnectProjectSource(projectId, active.id); setActiveId(null); await loadSources(); });
                      }}
                      className="rounded-lg border border-hair px-2 py-1 text-xs text-muted hover:text-red-400"
                    >
                      {isRu ? 'Отключить от проекта' : 'Disconnect from project'}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => void loadListing()}
                  title={isRu ? 'Обновить список файлов' : 'Refresh the file list'}
                  aria-label={isRu ? 'Обновить список файлов' : 'Refresh the file list'}
                  className="p-1.5 rounded-lg border border-hair text-muted hover:text-body"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                </button>
                {canWrite && (
                  <>
                    <input ref={fileInputRef} type="file" multiple hidden onChange={(e) => e.target.files && void upload(e.target.files)} />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1 text-xs font-semibold text-[var(--imp-color-text-on-primary)]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {isRu ? 'Загрузить файлы в эту папку' : 'Upload files to this folder'}
                    </button>
                  </>
                )}
              </div>
            </div>
            {error && <div className="mx-4 mt-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-body">{error}</div>}
            <div className="flex-1 min-h-0 overflow-y-auto p-2">
              {listing && listing.entries.length === 0 && (
                <div className="p-4 text-xs text-muted">
                  {canWrite
                    ? isRu ? 'Папка пуста. Перетащи сюда файлы или нажми «Загрузить файлы в эту папку».' : 'The folder is empty. Drop files here or press “Upload files to this folder”.'
                    : isRu ? 'Папка пуста.' : 'The folder is empty.'}
                </div>
              )}
              {listing?.entries.map((e) => (
                <div key={e.path} className="group flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 hover:bg-card">
                  <span className={e.kind === 'dir' ? 'text-primary' : 'text-muted'}>
                    {e.kind === 'dir' ? <Folder className="h-4 w-4" /> : <FileIcon className="h-4 w-4" />}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      e.kind === 'dir'
                        ? setPath(e.path)
                        : void act(async () => openExternalUrl(await sourceFileLink(projectId, active.id, e.path)))
                    }
                    className="flex-1 min-w-0 text-left text-sm text-body truncate"
                    title={e.kind === 'dir' ? (isRu ? 'Открыть папку' : 'Open folder') : isRu ? 'Открыть файл' : 'Open file'}
                  >
                    {e.name}
                  </button>
                  <span className="text-xs text-subtle w-20 text-right">{e.kind === 'file' ? sizeText(e.size) : ''}</span>
                  <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100">
                    {e.kind === 'file' && (
                      <button
                        type="button"
                        title={isRu ? 'Скачать файл' : 'Download file'}
                        aria-label={isRu ? 'Скачать файл' : 'Download file'}
                        onClick={() => void act(async () => openExternalUrl(await sourceFileLink(projectId, active.id, e.path)))}
                        className="p-1 rounded text-muted hover:text-body"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canWrite && (
                      <>
                        <button
                          type="button"
                          title={isRu ? 'Переименовать' : 'Rename'}
                          aria-label={isRu ? 'Переименовать' : 'Rename'}
                          onClick={() => {
                            const name = window.prompt(isRu ? 'Новое имя' : 'New name', e.name);
                            if (name && name !== e.name) {
                              const dir = e.path.slice(0, e.path.lastIndexOf('/')) || '/';
                              void act(() => moveSourceFile(projectId, active.id, e.path, joinPath(dir, name)));
                            }
                          }}
                          className="p-1 rounded text-muted hover:text-body"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title={isRu ? 'Удалить' : 'Delete'}
                          aria-label={isRu ? 'Удалить' : 'Delete'}
                          onClick={() => {
                            const ok = window.confirm(isRu ? `Удалить «${e.name}» из хранилища?` : `Delete “${e.name}” from the storage?`);
                            if (ok) void act(() => deleteSourceFile(projectId, active.id, e.path));
                          }}
                          className="p-1 rounded text-muted hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      {connectOpen && (
        <ConnectStorageDialog
          isRu={isRu}
          projectName={projectName}
          onClose={() => setConnectOpen(false)}
          onConnect={async (input) => {
            const src = await connectProjectSource(projectId, input);
            await loadSources();
            if (src) {
              setActiveId(src.id);
              setPath('/');
            }
          }}
        />
      )}
    </div>
  );
};
