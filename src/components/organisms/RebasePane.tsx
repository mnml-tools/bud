import { useEffect, useRef, useState } from 'react'
import type { GitWorkspace } from '../../hooks/useGitWorkspace'
import { Button } from '../atoms/Button'
import { DiffLines } from '../molecules/DiffLines'
import { GitDialog } from '../molecules/GitDialog'

type Resolution = 'upstream' | 'replayed' | 'skip' | 'abort'

const unmerged = ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']

const labels = {
  upstream: 'Use upstream version',
  replayed: 'Use replayed commit version',
  skip: 'Skip commit',
  abort: 'Abort rebase'
}

export function RebasePane({ workspace }: { workspace: GitWorkspace }) {
  const repo = workspace.repository!
  const conflicts = (repo.changes ?? []).filter((file) => unmerged.includes(file.status))
  const [selected, setSelected] = useState('')
  const [confirm, setConfirm] = useState<{ action: Resolution; file?: string } | null>(null)
  const [preview, setPreview] = useState<{ path: string; diff: string; error: string } | null>(null)
  const path = conflicts.find((file) => file.path === selected)?.path ?? conflicts[0]?.path
  const activePreview = preview?.path === path ? preview : null
  const busy = !!workspace.busy
  const fileDiff = useRef(workspace.fileDiff)
  fileDiff.current = workspace.fileDiff

  useEffect(() => {
    if (!path) return

    let cancelled = false
    fileDiff.current(path, false).then(
      (diff) => {
        if (!cancelled) setPreview({ path, diff, error: '' })
      },
      (error) => {
        if (!cancelled) setPreview({ path, diff: '', error: String(error) })
      }
    )
    return () => {
      cancelled = true
    }
  }, [repo, path])

  const ask = (action: Resolution, file?: string) => setConfirm({ action, file })

  return (
    <section className="git-rebase-pane" aria-labelledby="rebase-heading">
      <div className="git-rebase-heading">
        <h2 id="rebase-heading">Rebase in progress</h2>
        <p role="status">
          {conflicts.length
            ? `${conflicts.length} conflicted ${conflicts.length === 1 ? 'file' : 'files'} remaining`
            : 'All conflicts are resolved. Continue to replay the remaining commits.'}
        </p>
      </div>
      {path && (
        <div className="git-rebase-files">
          <div className="git-rebase-list" aria-label="Conflicted files" role="group">
            {conflicts.map((file) => (
              <Button
                key={file.path}
                aria-pressed={path === file.path}
                title={file.path}
                onClick={() => setSelected(file.path)}
              >
                {file.path}
              </Button>
            ))}
          </div>
          <div className="git-rebase-preview">
            <div className="git-rebase-file-heading">
              <strong title={path}>{path}</strong>
              <p>Choose a whole-file version, or edit the file in your editor and mark it resolved.</p>
              <div className="git-rebase-actions">
                <Button disabled={busy} onClick={() => ask('upstream', path)}>
                  {labels.upstream}
                </Button>
                <Button disabled={busy} onClick={() => ask('replayed', path)}>
                  {labels.replayed}
                </Button>
                <Button disabled={busy} onClick={() => void workspace.rebaseAction('stage', path)}>
                  Mark resolved
                </Button>
              </div>
            </div>
            {activePreview?.error ? (
              <p className="git-diff-message" role="alert">
                {activePreview.error}
              </p>
            ) : activePreview?.diff ? (
              <DiffLines diff={activePreview.diff} path={path} />
            ) : (
              <p className="git-diff-message" role="status">
                {activePreview ? 'No text diff available for this conflict.' : 'Loading conflict diff…'}
              </p>
            )}
          </div>
        </div>
      )}
      <div className="git-rebase-actions git-rebase-footer">
        <Button disabled={busy} onClick={() => ask('abort')}>
          {labels.abort}
        </Button>
        <Button disabled={busy} onClick={() => ask('skip')}>
          {labels.skip}
        </Button>
        <Button
          className="primary"
          disabled={busy || conflicts.length > 0}
          onClick={() => void workspace.rebaseAction('continue')}
        >
          Continue rebase
        </Button>
      </div>
      {confirm && (
        <GitDialog title={`${labels[confirm.action]}?`} busy={busy} onDismiss={() => setConfirm(null)}>
          {confirm.file ? (
            <p>
              Replace your working copy of <strong>{confirm.file}</strong> with this version and stage the result?
            </p>
          ) : (
            <p>
              {confirm.action === 'abort'
                ? 'Return the branch to its pre-rebase state and discard conflict resolutions from this rebase?'
                : 'Drop the current commit from the rebased branch and continue with the remaining commits?'}
            </p>
          )}
          <div className="discard-actions">
            <Button disabled={busy} onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              className={confirm.file ? 'primary' : 'git-discard-action'}
              disabled={busy}
              onClick={async () => {
                if (await workspace.rebaseAction(confirm.action, confirm.file)) setConfirm(null)
              }}
            >
              {labels[confirm.action]}
            </Button>
          </div>
        </GitDialog>
      )}
    </section>
  )
}
