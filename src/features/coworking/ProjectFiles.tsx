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
import { tx } from '../../lib/i18n';

// each kind's words are in the language files ("projectFiles.kind.*")
const KIND_LOOK: Record<string, { icon: React.ReactNode }> = {
  imperal: { icon: <Cloud className="h-4 w-4" /> },
  s3: { icon: <HardDrive className="h-4 w-4" /> },
  webdav: { icon: <Cloud className="h-4 w-4" /> },
  sftp: { icon: <Server className="h-4 w-4" /> },
};

function errText(err: unknown): string {
  // the built-in cloud storage is not browsable through the storages' door yet (gateway): say so plainly
  if (err instanceof ApiRequestError && err.errorCode === 'source_not_found') {
    // one language, the person's (owner 12-14: the message was written in two at once)
    return tx('projectFiles.files_in_this_storage_cannot_be');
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
  projectName: string;
  onClose: () => void;
  onConnect: (input: Parameters<typeof connectProjectSource>[1]) => Promise<void>;
}> = ({ projectName, onClose, onConnect }) => {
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
      await onConnect({ kind, label: label.trim() || tx(`projectFiles.kind.${kind}`), rights, config, credential: secretPart });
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
      <div className="w-full max-w-lg surface-overlay border p-5 flex flex-col gap-3 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-base font-semibold text-body">
              {tx('projectFiles.connect_a_storage_to', { projectName })}
            </div>
            <div className="text-xs text-muted mt-0.5">
              {tx('projectFiles.keys_go_once_to_imperal')}
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label={tx('projectFiles.close')} data-size="xs" className="button-ghost icon-btn">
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
 kind === k ? 'state-selected text-body font-semibold' : 'divide-hairline text-muted hover:text-body'
 }`}
            >
              {KIND_LOOK[k].icon}
              {tx(`projectFiles.kind.${k}`)}
            </button>
          ))}
        </div>

        <label className="flex flex-col gap-1 text-xs text-muted">
          {tx('projectFiles.name_in_the_project')}
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={tx(`projectFiles.kind.${kind}`)}
            data-size="sm" className="control-base"
          />
        </label>

        {fields.map((f) => (
          <label key={f.key} className="flex flex-col gap-1 text-xs text-muted">
            <span>
              {tx(`projectFiles.field.${kind}.${f.key}`)}
              {f.required && <span className="text-danger"> *</span>}
              {f.secret && <span className="ml-1 text-2xs text-subtle">{tx('projectFiles.goes_to_the_key_vault')}</span>}
            </span>
            {f.multiline ? (
              <textarea
                rows={4}
                value={values[f.key] || ''}
                onChange={(e) => setValues((p) => ({ ...p, [f.key]: e.target.value }))}
                autoComplete="off"
                spellCheck={false}
                data-size="sm" className="control-base font-mono"
              />
            ) : (
              <input
                type={f.secret ? 'password' : 'text'}
                value={values[f.key] || ''}
                onChange={(e) => setValues((p) => ({ ...p, [f.key]: e.target.value }))}
                placeholder={f.placeholder}
                autoComplete="off"
                spellCheck={false}
                data-size="sm" className="control-base"
              />
            )}
          </label>
        ))}

        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted">{tx('projectFiles.what_may_be_done_with')}</span>
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                ['read', tx('projectFiles.only_view_and_download')],
                ['read_write', tx('projectFiles.view_upload_and_change')],
              ] as const
            ).map(([r, text]) => (
              <button
                key={r}
                type="button"
                onClick={() => setRights(r)}
                className={`rounded-lg border px-2.5 py-2 text-xs text-left ${
 rights === r ? 'state-selected text-body font-semibold' : 'divide-hairline text-muted'
 }`}
              >
                {text}
              </button>
            ))}
          </div>
          <span className="text-xs text-subtle">
            {tx('projectFiles.project_agents_only_view_by')}
          </span>
        </div>

        {error && <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-body">{error}</div>}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} data-size="xs" className="button-base button-secondary">
            {tx('projectFiles.cancel')}
          </button>
          <button
            type="button"
            data-testid="connect-storage-submit"
            disabled={missing || busy}
            onClick={() => void submit()}
            data-size="xs" className="button-base button-primary border"
          >
            {busy ? (tx('projectFiles.checking_access')) : tx('projectFiles.check_and_connect')}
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
export const ProjectFiles: React.FC<{ projectId: string; projectName: string; disabled?: boolean }> = ({
  projectId,
  projectName,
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
        {tx('projectFiles.project_files_and_storage_connections')}
      </div>
    );
  }

  return (
    <div data-testid="project-files" className="flex-1 min-h-0 flex">
      <aside className="w-60 shrink-0 border-r divide-hairline p-3 flex flex-col gap-1.5 overflow-y-auto">
        <div className="px-1 text-2xs font-semibold uppercase tracking-wider text-subtle">
          {tx('projectFiles.where_the_project_files_are')}
        </div>
        {sourcesError && <div className="text-xs text-danger px-1">{sourcesError}</div>}
        {(sources || []).map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => {
              setActiveId(s.id);
              setPath('/');
            }}
            className={`w-full text-left rounded-xl border px-2.5 py-2 transition-colors ${
 s.id === activeId ? 'border-primary/45 bg-primary/10' : 'border-hair bg-app/70 hover:bg-card'
 }`}
          >
            <div className="flex items-center gap-2 text-xs font-medium text-body">
              <span className="text-primary">{KIND_LOOK[s.kind]?.icon ?? <HardDrive className="h-4 w-4" />}</span>
              <span className="truncate flex-1">{s.kind === 'imperal' ? tx('projectFiles.kind.imperal') : s.label}</span>
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${s.status === 'ok' ? 'bg-success' : s.status === 'failed' ? 'bg-danger-fill' : 'bg-warning'}`}
                title={
                  s.status === 'ok'
                    ? tx('projectFiles.access_checked')
                    : s.status === 'failed'
                      ? tx('projectFiles.no_access_check_the_connection')
                      : tx('projectFiles.not_checked_yet')
                }
              />
            </div>
            <div className="text-2xs text-muted mt-0.5">
              {s.rights === 'read_write' ? (tx('projectFiles.view_and_change')) : tx('projectFiles.view_only')}
            </div>
          </button>
        ))}
        <button
          type="button"
          data-testid="connect-storage-btn"
          disabled={disabled}
          onClick={() => setConnectOpen(true)}
          title={disabled ? (tx('projectFiles.the_project_must_reach_the')) : undefined}
          className="button-base button-secondary text-sm mt-1"
        >
          <Plug className="h-3.5 w-3.5" />
          {tx('projectFiles.connect_a_storage_to_this')}
        </button>
      </aside>

      <section
        className={`flex-1 min-w-0 flex flex-col ${dragOver ? 'ring-2 ring-inset ring-primary' : ''}`}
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
          <div className="p-6 text-sm text-muted">{tx('projectFiles.choose_where_the_files_are')}</div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b divide-hairline">
              <div className="flex items-center gap-0.5 text-xs min-w-0 overflow-x-auto">
                {pathCrumbs(path).map((c, i) => (
                  <React.Fragment key={c.path}>
                    {i > 0 && <ChevronRight className="h-3 w-3 text-subtle shrink-0" />}
                    <button type="button" onClick={() => setPath(c.path)} className="px-1 py-0.5 item-interactive text-body truncate">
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
                      data-size="xs" className="button-base button-secondary"
                      title={tx('projectFiles.check_access_to_this_storage')}
                    >
                      {tx('projectFiles.check_access')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const ok = window.confirm(
                          tx('projectFiles.disconnect_from_the_project_its', { label: active.label })
                        );
                        if (ok) void act(async () => { await disconnectProjectSource(projectId, active.id); setActiveId(null); await loadSources(); });
                      }}
                      data-size="xs" className="button-base button-secondary"
                    >
                      {tx('projectFiles.disconnect_from_project')}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => void loadListing()}
                  title={tx('projectFiles.refresh_the_file_list')}
                  aria-label={tx('projectFiles.refresh_the_file_list')}
                  data-size="xs" className="button-base button-secondary"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                </button>
                {canWrite && (
                  <>
                    <input ref={fileInputRef} type="file" multiple hidden onChange={(e) => e.target.files && void upload(e.target.files)} />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      data-size="xs" className="button-base button-primary border"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {tx('projectFiles.upload_files_to_this_folder')}
                    </button>
                  </>
                )}
              </div>
            </div>
            {error && <div className="mx-4 mt-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-body">{error}</div>}
            <div className="flex-1 min-h-0 overflow-y-auto p-2">
              {listing && listing.entries.length === 0 && (
                <div className="p-4 text-xs text-muted">
                  {canWrite
                    ? tx('projectFiles.the_folder_is_empty_drop')
                    : tx('projectFiles.the_folder_is_empty')}
                </div>
              )}
              {listing?.entries.map((e) => (
                <div key={e.path} className="group flex items-center gap-2.5 item-interactive px-2.5 py-1.5">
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
                    title={e.kind === 'dir' ? (tx('projectFiles.open_folder')) : tx('projectFiles.open_file')}
                  >
                    {e.name}
                  </button>
                  <span className="text-xs text-subtle w-20 text-right">{e.kind === 'file' ? sizeText(e.size) : ''}</span>
                  <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100">
                    {e.kind === 'file' && (
                      <button
                        type="button"
                        title={tx('projectFiles.download_file')}
                        aria-label={tx('projectFiles.download_file')}
                        onClick={() => void act(async () => openExternalUrl(await sourceFileLink(projectId, active.id, e.path)))}
                        data-size="xs" className="button-ghost icon-btn"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canWrite && (
                      <>
                        <button
                          type="button"
                          title={tx('projectFiles.rename')}
                          aria-label={tx('projectFiles.rename')}
                          onClick={() => {
                            const name = window.prompt(tx('projectFiles.new_name'), e.name);
                            if (name && name !== e.name) {
                              const dir = e.path.slice(0, e.path.lastIndexOf('/')) || '/';
                              void act(() => moveSourceFile(projectId, active.id, e.path, joinPath(dir, name)));
                            }
                          }}
                          data-size="xs" className="button-ghost icon-btn"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title={tx('projectFiles.delete')}
                          aria-label={tx('projectFiles.delete')}
                          onClick={() => {
                            const ok = window.confirm(tx('projectFiles.delete_from_the_storage', { name: e.name }));
                            if (ok) void act(() => deleteSourceFile(projectId, active.id, e.path));
                          }}
                          data-size="xs" className="button-ghost icon-btn"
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
