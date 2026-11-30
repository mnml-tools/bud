import { useEffect, useRef, useState } from 'react'
import { Channel, isTauri } from '@tauri-apps/api/core'
import { loadRepositoryTabs, parseRepositoryTabs } from '../lib/repositoryTabs'
import type { GitRequest } from '../services/git'
import { loadHistory, openRepository } from '../services/git'
import type { Branch, History, Repository, SavedRepository, SshKey } from '../types/git'

function readSaved<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}

function persist(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    console.warn('Unable to save Bud preferences; changes will last for this session only.', error)
  }
}

export function useGitWorkspace(request: GitRequest) {
  const [saved, setSaved] = useState<SavedRepository[]>(() => readSaved('bud.repositories', []))
  const [keys, setKeys] = useState<SshKey[]>(() => readSaved('bud.sshKeys', []))
  const [defaultKey, setDefaultKey] = useState<string>(() => readSaved('bud.defaultSshKey', ''))
  const [repository, setRepository] = useState<Repository | null>(null)
  const [history, setHistory] = useState<History>({ commits: [], hasMore: false })
  const [tabsRestored, setTabsRestored] = useState(false)
  const [busy, setBusy] = useState('')
  const [switchingBranch, setSwitchingBranch] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [remote, setRemote] = useState('')
  const [openedRepositories, setOpenedRepositories] = useState<Repository[]>([])
  const sessions = useRef(
    new Map<string, { repository: Repository; history: History; remote: string; limit: number }>()
  )
  const lock = useRef(false)
  const limit = useRef(300)
  const activeSaved = saved.find((item) => item.path === repository?.path)
  const activeKeyId = activeSaved?.keyId ?? defaultKey
  const activeKey = keys.find((key) => key.id === activeKeyId)
  const repositoryPath = repository?.path
  const hasOrigin = repository?.remotes.includes('origin') ?? false
  const keyPath = activeKey?.path

  useEffect(() => {
    let cancelled = false
    lock.current = true
    setBusy('Restoring repositories')
    const state = parseRepositoryTabs(readSaved('bud.openRepositoryTabs', null))

    void loadRepositoryTabs(request, state).then(({ sessions: restored, active, failed }) => {
      if (cancelled) return

      for (const session of restored) sessions.current.set(session.repository.path, session)
      setOpenedRepositories(restored.map((session) => session.repository))
      if (active) {
        setRepository(active.repository)
        setHistory(active.history)
        setRemote(active.remote)
        limit.current = active.limit
      }
      if (failed) setError(`Could not reopen ${failed} saved ${failed === 1 ? 'repository' : 'repositories'}.`)
      lock.current = false
      setBusy('')
      setTabsRestored(true)
    })

    return () => {
      cancelled = true
    }
  }, [request])

  useEffect(() => {
    if (!tabsRestored) return

    persist('bud.openRepositoryTabs', {
      paths: openedRepositories.map((repo) => repo.path),
      active: repository?.path ?? null
    })
  }, [tabsRestored, openedRepositories, repository?.path])

  useEffect(() => {
    if (!repositoryPath || !isTauri()) return

    const id = crypto.randomUUID()
    let disposed = false
    let pending = false
    let refreshing = false
    let timer: number | undefined
    const schedule = () => {
      if (disposed) return
      pending = true
      window.clearTimeout(timer)
      timer = window.setTimeout(refreshChanges, 300)
    }
    const refreshChanges = async () => {
      if (disposed || !pending) return
      if (lock.current || refreshing) {
        timer = window.setTimeout(refreshChanges, 500)
        return
      }

      pending = false
      refreshing = true
      lock.current = true

      try {
        const repo = await openRepository(request, repositoryPath)
        if (!disposed) setRepository(repo)
      } catch (error) {
        if (!disposed)
          setError(`Unable to refresh local changes: ${String(error instanceof Error ? error.message : error)}`)
      } finally {
        refreshing = false
        lock.current = false
        if (pending && !disposed) schedule()
      }
    }
    const channel = new Channel<null>()
    channel.onmessage = schedule
    const subscription = request('git_watch_repository', { path: repositoryPath, id, onChange: channel })
    subscription
      .then(() => schedule())
      .catch((error) => {
        if (!disposed)
          setError(`Unable to watch local changes: ${String(error instanceof Error ? error.message : error)}`)
      })
    window.addEventListener('focus', schedule)

    return () => {
      disposed = true
      window.clearTimeout(timer)
      window.removeEventListener('focus', schedule)
      void subscription.then(() => request('git_unwatch_repository', { id })).catch(() => {})
    }
  }, [repositoryPath, request])

  useEffect(() => {
    if (!repositoryPath || !hasOrigin) return

    let cancelled = false
    const timer = window.setInterval(
      async () => {
        if (lock.current) return

        lock.current = true
        setBusy('Checking origin')

        try {
          await request<string>('git_remote', {
            path: repositoryPath,
            action: 'fetch',
            remote: 'origin',
            key: keyPath ?? null
          })
          if (cancelled) return

          const repo = await openRepository(request, repositoryPath)
          const next = await loadHistory(request, repositoryPath, limit.current)
          if (cancelled) return

          setRepository(repo)
          setHistory(next)
        } catch (error) {
          if (!cancelled)
            setError(`Automatic origin check failed: ${String(error instanceof Error ? error.message : error)}`)
        } finally {
          lock.current = false
          setBusy('')
        }
      },
      5 * 60 * 1000
    )

    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [repositoryPath, hasOrigin, keyPath, request])

  useEffect(() => {
    if (!notice) return

    const timer = window.setTimeout(() => setNotice(''), 2500)

    return () => window.clearTimeout(timer)
  }, [notice])

  const saveSession = () => {
    if (repository) sessions.current.set(repository.path, { repository, history, remote, limit: limit.current })
  }

  const restoreSession = (path: string) => {
    const session = sessions.current.get(path)
    if (!session) return false

    setRepository(session.repository)
    setHistory(session.history)
    setRemote(session.remote)
    limit.current = session.limit
    setNotice('')
    return true
  }

  const run = async (label: string, action: () => Promise<void>) => {
    if (lock.current) return false

    lock.current = true
    setBusy(label)
    setError('')
    setNotice('')

    try {
      await action()
      return true
    } catch (error) {
      setError(String(error instanceof Error ? error.message : error))
      return false
    } finally {
      lock.current = false
      setBusy('')
    }
  }

  const remember = (repo: Repository, keyId?: string, avatarColor?: string) => {
    setSaved((previous) => {
      const existing = previous.find((item) => item.path === repo.path)
      const next = [
        {
          path: repo.path,
          name: repo.name,
          keyId: keyId ?? existing?.keyId ?? defaultKey,
          avatarColor: avatarColor ?? existing?.avatarColor
        },
        ...previous.filter((item) => item.path !== repo.path)
      ]
      persist('bud.repositories', next)
      return next
    })
  }

  const activate = async (repo: Repository, keyId?: string, avatarColor?: string) => {
    const next = await loadHistory(request, repo.path)
    saveSession()
    setOpenedRepositories((previous) =>
      previous.some((item) => item.path === repo.path) ? previous : [...previous, repo]
    )
    remember(repo, keyId, avatarColor)
    limit.current = 300
    setRepository(repo)
    setHistory(next)
    setRemote(repo.remotes.includes('origin') ? 'origin' : (repo.remotes[0] ?? ''))
  }

  const open = (path: string, avatarColor?: string) =>
    run('Opening repository', async () => {
      saveSession()
      if (restoreSession(path)) return

      await activate(await openRepository(request, path), undefined, avatarColor)
    })

  const cliOpen = useRef(open)
  cliOpen.current = open

  useEffect(() => {
    if (!tabsRestored || !isTauri()) return

    let disposed = false
    let processing = false
    let timer: number | undefined
    const pending: string[] = []
    const process = async () => {
      if (disposed || processing || !pending.length) return
      if (lock.current) {
        timer = window.setTimeout(process, 100)
        return
      }

      processing = true
      const path = pending.shift()!
      await cliOpen.current(path)
      processing = false
      if (!disposed && pending.length) void process()
    }
    const channel = new Channel<string>()
    channel.onmessage = (path) => {
      if (disposed) return
      pending.push(path)
      void process()
    }
    void request('cli_subscribe', { onOpen: channel }).catch((error) => {
      if (!disposed) setError(`Unable to receive terminal requests: ${String(error)}`)
    })

    return () => {
      disposed = true
      window.clearTimeout(timer)
    }
  }, [request, tabsRestored])

  const closeTab = (path: string) => {
    if (lock.current) return

    const remaining = openedRepositories.filter((item) => item.path !== path)
    sessions.current.delete(path)
    setOpenedRepositories(remaining)
    if (repository?.path !== path) return

    const index = openedRepositories.findIndex((item) => item.path === path)
    const next = remaining[Math.min(index, remaining.length - 1)]
    if (next && restoreSession(next.path)) return

    setRepository(null)
    setHistory({ commits: [], hasMore: false })
    setNotice('')
  }

  const pick = () =>
    run('Opening repository', async () => {
      const path = await request<string | null>('git_pick_path', { file: false })
      if (path) await activate(await openRepository(request, path))
    })

  const clone = (url: string, parent: string, name: string, keyId: string, avatarColor?: string) =>
    run('Cloning repository', async () => {
      const key = keys.find((item) => item.id === keyId)
      const repo = await request<Repository>('git_clone', { url, parent, name, key: key?.path ?? null })
      await activate(repo, keyId, avatarColor)
    })

  const create = (parent: string, name: string, avatarColor: string) =>
    run('Creating repository', async () => {
      const repo = await request<Repository>('git_init', { parent, name })
      await activate(repo, undefined, avatarColor)
    })

  const refresh = () =>
    run('Refreshing', async () => {
      if (!repository) return

      const repo = await openRepository(request, repository.path)
      const next = await loadHistory(request, repo.path, limit.current)
      setRepository(repo)
      setHistory(next)
      setRemote((previous) => (repo.remotes.includes(previous) ? previous : (repo.remotes[0] ?? '')))
    })

  const more = () =>
    run('Loading history', async () => {
      if (!repository) return

      const nextLimit = limit.current + 300
      const next = await loadHistory(request, repository.path, nextLimit)
      limit.current = nextLimit
      setHistory(next)
    })

  const checkout = (branch: string) =>
    run('Switching branch', async () => {
      if (!repository) return

      setSwitchingBranch(branch)

      try {
        const repo = await request<Repository>('git_checkout', { path: repository.path, branch })
        setRepository(repo)
        const target = repo.branches.find((item) => item.current)
        const refsUnchanged =
          repo.branches.length === repository.branches.length &&
          repo.branches.every((item) =>
            repository.branches.some(
              (previous) =>
                previous.name === item.name && previous.remote === item.remote && previous.hash === item.hash
            )
          )

        if (
          target &&
          repository.currentBranch !== 'Detached HEAD' &&
          refsUnchanged &&
          history.commits.some((commit) => commit.hash === target.hash)
        ) {
          setHistory((previous) => ({
            ...previous,
            commits: previous.commits.map((commit) => {
              const refs = commit.refs
                .split(', ')
                .map((ref) => (ref === 'HEAD' ? '' : ref.replace(/^HEAD -> /, '')))
                .filter(Boolean)

              if (commit.hash === target.hash) {
                const index = refs.indexOf(branch)
                if (index >= 0) refs[index] = `HEAD -> ${branch}`
                else refs.unshift(`HEAD -> ${branch}`)
              }

              return { ...commit, refs: refs.join(', ') }
            })
          }))
        } else {
          setHistory(await loadHistory(request, repo.path, limit.current))
        }
      } finally {
        setSwitchingBranch('')
      }
    })

  const checkoutCommit = (hash: string) =>
    run('Checking out commit', async () => {
      if (!repository) return

      const repo = await request<Repository>('git_checkout_commit', { path: repository.path, hash })
      setRepository(repo)
      setHistory(await loadHistory(request, repo.path, limit.current))
    })

  const remoteAction = async (action: 'fetch' | 'pull' | 'pull-merge' | 'pull-rebase' | 'push') => {
    let diverged = false
    const success = await run(action === 'fetch' ? 'Fetching' : action === 'push' ? 'Pushing' : 'Pulling', async () => {
      if (!repository) return

      try {
        const message = await request<string>('git_remote', {
          path: repository.path,
          action,
          remote: action === 'push' ? remote : 'origin',
          key: activeKey?.path ?? null
        })
        setNotice(message)
      } catch (error) {
        if (action === 'pull' && String(error).includes('PULL_DIVERGED:')) diverged = true
        else throw error
      } finally {
        const repo = await openRepository(request, repository.path)
        setRepository(repo)
        setHistory(await loadHistory(request, repo.path, limit.current))
      }
    })

    return diverged ? 'diverged' : success
  }

  const updateRebase = (label: string, command: string, args: Record<string, unknown>) =>
    run(label, async () => {
      if (!repository) return

      try {
        const repo = await request<Repository>(command, { path: repository.path, ...args })
        setRepository(repo)
        setHistory(await loadHistory(request, repo.path, limit.current))
      } catch (error) {
        const repo = await openRepository(request, repository.path)
        setRepository(repo)
        setHistory(await loadHistory(request, repo.path, limit.current))
        throw error
      }
    })

  const startRebase = (branch: Branch) =>
    updateRebase('Rebasing', 'git_rebase_start', { branch: branch.name, remote: branch.remote })

  const rebaseAction = (action: 'continue' | 'abort' | 'skip' | 'upstream' | 'replayed' | 'stage', file?: string) =>
    updateRebase(
      {
        continue: 'Continuing rebase',
        abort: 'Aborting rebase',
        skip: 'Skipping commit',
        upstream: 'Resolving conflict',
        replayed: 'Resolving conflict',
        stage: 'Staging resolution'
      }[action],
      'git_rebase_action',
      { action, file: file ?? null }
    )

  const branchAction = async (
    branch: string,
    action: 'new' | 'delete' | 'force-delete' | 'merge',
    name?: string,
    deleteOrigin = false
  ) => {
    let unmerged = false
    const success = await run(
      { new: 'Creating branch', delete: 'Deleting branch', 'force-delete': 'Deleting branch', merge: 'Merging branch' }[
        action
      ],
      async () => {
        if (!repository) return

        try {
          setRepository(
            await request<Repository>('git_branch_action', {
              path: repository.path,
              branch,
              action,
              name: name ?? null,
              deleteOrigin,
              key: activeKey?.path ?? null
            })
          )
          setHistory(await loadHistory(request, repository.path, limit.current))
        } catch (error) {
          if (action === 'delete' && String(error).includes('BRANCH_NOT_MERGED:')) {
            unmerged = true
            return
          }

          setRepository(await openRepository(request, repository.path))
          setHistory(await loadHistory(request, repository.path, limit.current))
          throw error
        }
      }
    )

    return unmerged ? 'unmerged' : success
  }

  const createTag = (hash: string, name: string, pushOrigin = false) =>
    run('Creating tag', async () => {
      if (!repository) return

      setRepository(await request<Repository>('git_create_tag', { path: repository.path, hash, name }))
      setHistory(await loadHistory(request, repository.path, limit.current))
      if (pushOrigin) {
        try {
          await request('git_push_tag', { path: repository.path, name, key: activeKey?.path ?? null })
          setNotice(`Tag ${name} created and pushed to origin.`)
        } catch (error) {
          setError(
            `Tag ${name} was created locally, but pushing to origin failed: ${String(error instanceof Error ? error.message : error)}`
          )
        }
      }
    })

  const pushTag = (name: string) =>
    run('Pushing tag', async () => {
      if (!repository) return

      await request('git_push_tag', { path: repository.path, name, key: activeKey?.path ?? null })
      setNotice(`Tag ${name} pushed to origin.`)
    })

  const deleteTag = (name: string, deleteOrigin: boolean) =>
    run('Deleting tag', async () => {
      if (!repository) return

      try {
        setRepository(
          await request<Repository>('git_delete_tag', {
            path: repository.path,
            name,
            deleteOrigin,
            key: activeKey?.path ?? null
          })
        )
        setHistory(await loadHistory(request, repository.path, limit.current))
      } catch (error) {
        setRepository(await openRepository(request, repository.path))
        setHistory(await loadHistory(request, repository.path, limit.current))
        throw error
      }
    })

  const chooseKey = (keyId: string) => {
    if (!repository) return

    const next = saved.map((item) => (item.path === repository.path ? { ...item, keyId } : item))
    persist('bud.repositories', next)
    setSaved(next)
  }

  const fileDiff = (file: string, staged: boolean) =>
    request<string>('git_file_diff', { path: repository!.path, file, staged })

  const imageDiff = (file: string, staged: boolean) =>
    request<{ before: string | null; after: string | null }>('git_image_diff', { path: repository!.path, file, staged })

  const commit = (message: string, description: string, skipHooks = false) =>
    run('Committing', async () => {
      if (!repository) return

      const repo = await request<Repository>('git_commit', { path: repository.path, message, description, skipHooks })
      setRepository(repo)
      setHistory(await loadHistory(request, repo.path, limit.current))
      setNotice('Changes committed successfully.')
    })

  const fileAction = (paths: string[], action: 'stage' | 'unstage' | 'discard') =>
    run({ stage: 'Staging files', unstage: 'Unstaging files', discard: 'Discarding changes' }[action], async () => {
      if (!repository) return

      try {
        setRepository(await request<Repository>('git_file_action', { path: repository.path, paths, action }))
      } catch (error) {
        setRepository(await openRepository(request, repository.path))
        throw error
      }
    })

  const hunkAction = (file: string, staged: boolean, hunk: number, expectedDiff: string) =>
    run(staged ? 'Unstaging change' : 'Staging change', async () => {
      if (!repository) return

      try {
        setRepository(
          await request<Repository>('git_hunk_action', { path: repository.path, file, staged, hunk, expectedDiff })
        )
      } catch (error) {
        setRepository(await openRepository(request, repository.path))
        throw error
      }
    })

  const addKey = async (name: string, path: string, password = '') => {
    if (keys.some((key) => key.path === path)) throw new Error('This key is already registered.')

    const validated = await request<string>('git_validate_key', { path })
    if (keys.some((key) => key.path === validated)) throw new Error('This key is already registered.')

    if (password) await request('git_save_key_password', { path: validated, password })

    const next = [...keys, { id: crypto.randomUUID(), name, path: validated, hasPassword: !!password }]
    persist('bud.sshKeys', next)
    setKeys(next)
  }

  const saveKeyPassword = async (id: string, password: string) => {
    const key = keys.find((item) => item.id === id)
    if (!key) throw new Error('Identity no longer exists.')

    await request('git_save_key_password', { path: key.path, password })
    const next = keys.map((item) => (item.id === id ? { ...item, hasPassword: !!password } : item))
    persist('bud.sshKeys', next)
    setKeys(next)
  }

  const setRepositoryColor = (path: string, avatarColor: string) => {
    const next = saved.map((item) => (item.path === path ? { ...item, avatarColor } : item))
    persist('bud.repositories', next)
    setSaved(next)
  }

  const removeKey = async (id: string) => {
    const key = keys.find((item) => item.id === id)
    if (key) await request('git_save_key_password', { path: key.path, password: '' })

    const next = keys.filter((key) => key.id !== id)
    const nextSaved = saved.map((item) => (item.keyId === id ? { ...item, keyId: '' } : item))
    persist('bud.sshKeys', next)
    persist('bud.repositories', nextSaved)
    setKeys(next)
    setSaved(nextSaved)
    if (defaultKey === id) changeDefaultKey('')
  }

  const changeDefaultKey = (id: string) => {
    persist('bud.defaultSshKey', id)
    setDefaultKey(id)
  }

  const forget = (path: string) => {
    const next = saved.filter((item) => item.path !== path)
    persist('bud.repositories', next)
    setSaved(next)
  }

  return {
    request,
    saved,
    openedRepositories,
    restoring: !tabsRestored,
    closeTab,
    keys,
    defaultKey,
    repository,
    history,
    busy,
    error,
    notice,
    remote,
    activeKeyId,
    activeKey,
    setRemote,
    open,
    pick,
    clone,
    create,
    refresh,
    more,
    checkout,
    switchingBranch,
    checkoutCommit,
    remoteAction,
    branchAction,
    startRebase,
    rebaseAction,
    deleteTag,
    pushTag,
    createTag,
    fileDiff,
    commitDiff: (hash: string) => request<string>('git_commit_diff', { path: repository!.path, hash }),
    imageDiff,
    fileAction,
    hunkAction,
    commit,
    chooseKey,
    addKey,
    removeKey,
    saveKeyPassword,
    setRepositoryColor,
    changeDefaultKey,
    forget,
    close: () => {
      if (!lock.current) {
        saveSession()
        setRepository(null)
        setHistory({ commits: [], hasMore: false })
        setError('')
        setNotice('')
      }
    },
    clearError: () => setError('')
  }
}

export type GitWorkspace = ReturnType<typeof useGitWorkspace>
