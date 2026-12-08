import assert from 'node:assert/strict'
import test from 'node:test'
import { loadHistory } from '../src/services/git.ts'

test('history defaults to a 100-commit page', async () => {
  const request = async (_command, args) => args
  assert.deepEqual(await loadHistory(request, '/repo'), { path: '/repo', limit: 100 })
})

test('history can request older commits using an offset', async () => {
  const request = async (_command, args) => args
  assert.deepEqual(await loadHistory(request, '/repo', 100, 99), { path: '/repo', limit: 100, offset: 99 })
})
