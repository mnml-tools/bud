import { useState } from 'react'
import type { GitWorkspace } from '../../hooks/useGitWorkspace'
import type { Branch, BranchAction } from '../../types/git'
import { GitDialog } from '../molecules/GitDialog'
import { Button } from '../atoms/Button'

export function BranchActionDialog({
  workspace,
  branch,
  action,
  onDismiss
}: {
  workspace: GitWorkspace
  branch: Branch
  action: BranchAction
  onDismiss: () => void
}) {
  const renaming = action === 'rename'
  const needsName = action === 'new' || renaming
  const [name, setName] = useState(renaming ? branch.name : '')
  const [renameFailed, setRenameFailed] = useState(false)
  const [deleteOrigin, setDeleteOrigin] = useState(false)
  const [deleteFailure, setDeleteFailure] = useState<'unmerged' | 'other' | null>(null)
  const title = {
    new: 'New branch',
    rename: 'Rename branch',
    delete: 'Delete branch?',
    merge: 'Merge branch?',
    'checkout-remote': 'Check out remote branch?',
    'delete-remote': 'Delete remote branch?'
  }[action]
  const submitLabel = {
    new: 'Create branch',
    rename: 'Rename branch',
    delete: 'Delete branch',
    merge: 'Merge branch',
    'checkout-remote': 'Check out branch',
    'delete-remote': 'Delete remote branch'
  }[action]
  const busy = !!workspace.busy
  const trimmedName = name.trim()
  const invalidName = needsName && (!trimmedName || (renaming && trimmedName === branch.name))
  const canForceDelete =
    action === 'delete' &&
    deleteFailure !== null &&
    workspace.repository!.branches.some((item) => !item.remote && !item.current && item.name === branch.name)

  const submit = async (force = false) => {
    if (busy || invalidName || (force && !canForceDelete)) return

    const result = await workspace.branchAction(branch.name, force ? 'force-delete' : action, trimmedName, deleteOrigin)
    if (result === true) onDismiss()
    else if (renaming) setRenameFailed(true)
    else if (action === 'delete' && !force) setDeleteFailure(result === 'unmerged' ? 'unmerged' : 'other')
  }

  return (
    <GitDialog title={title} busy={busy} onDismiss={onDismiss}>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        {needsName ? (
          <>
            {renaming ? (
              <p>
                Enter a new name for local branch <strong>{branch.name}</strong>.
              </p>
            ) : (
              <p>
                Create and switch to a new branch from <strong>{branch.name}</strong>.
              </p>
            )}
            <label className="git-new-branch-label">
              Branch name
              <input
                aria-label="Branch name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setRenameFailed(false)
                }}
                disabled={busy}
                autoComplete="off"
                required
              />
            </label>
            {renameFailed && workspace.error && <p role="alert">{workspace.error}</p>}
          </>
        ) : action === 'delete' ? (
          <>
            <p>
              Delete local branch <strong>{branch.name}</strong>?
            </p>
            {canForceDelete && (
              <p role="alert">
                {deleteFailure === 'unmerged' ? 'This branch contains unmerged commits. ' : ''}
                Force deleting the local branch may make unmerged commits unreachable.
              </p>
            )}
            {workspace.repository!.remotes.includes('origin') && (
              <label className="git-delete-origin-option">
                <input
                  type="checkbox"
                  checked={deleteOrigin}
                  disabled={busy}
                  onChange={(event) => setDeleteOrigin(event.target.checked)}
                />
                <span>Also delete origin branch</span>
              </label>
            )}
          </>
        ) : action === 'checkout-remote' ? (
          <p>
            Switch to a local branch that tracks <strong>{branch.name}</strong>. Bud will create the local branch if
            needed.
          </p>
        ) : action === 'delete-remote' ? (
          <p>
            Delete <strong>{branch.name}</strong> from the remote repository? Any local branch will be kept.
          </p>
        ) : (
          <p>
            Merge <strong>{branch.name}</strong> into <strong>{workspace.repository!.currentBranch}</strong>?
          </p>
        )}
        <div className="discard-actions">
          <Button type="button" disabled={busy} onClick={onDismiss}>
            Cancel
          </Button>
          <Button
            type="submit"
            className={action === 'delete' || action === 'delete-remote' ? 'git-discard-action' : 'primary'}
            disabled={busy || invalidName}
          >
            {submitLabel}
          </Button>
          {canForceDelete && (
            <Button type="button" className="git-discard-action" disabled={busy} onClick={() => void submit(true)}>
              Force delete
            </Button>
          )}
        </div>
      </form>
    </GitDialog>
  )
}
