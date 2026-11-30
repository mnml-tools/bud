import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'

export const modes = ['light', 'dark'] as const

export type Theme = (typeof modes)[number]

const themeKey = 'bud.theme'
const listeners = new Set<() => void>()

function readTheme(): Theme {
  try {
    const stored = localStorage.getItem(themeKey)
    return modes.find((mode) => mode === stored) ?? 'light'
  } catch {
    return 'light'
  }
}

let current = readTheme()

function applyMode() {
  document.documentElement.dataset.theme = current

  if (isTauri())
    getCurrentWindow()
      .setTheme(current)
      .catch((error) => console.error('Unable to update native window theme:', error))
}

function notify() {
  listeners.forEach((listener) => listener())
}

function persist(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* Keep the current session usable if storage is unavailable. */
  }
}

applyMode()

export const getTheme = () => current

export function subscribeTheme(listener: () => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function setTheme(theme: Theme) {
  current = theme
  applyMode()
  persist(themeKey, theme)
  notify()
}

window.addEventListener('storage', (event) => {
  if (event.key === themeKey || event.key === null) {
    current = readTheme()
    applyMode()
    notify()
  }
})
