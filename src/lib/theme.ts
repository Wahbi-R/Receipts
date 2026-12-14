// Light / Dark / Auto, saved on this device. Auto follows the system setting.
// index.html applies the saved choice before the first paint; this keeps it
// applied afterwards (switch changes, and the system flipping while on Auto).
import { create } from 'zustand'

export type ThemeMode = 'light' | 'dark' | 'auto'

const KEY = 'receipts_theme'
const system = window.matchMedia('(prefers-color-scheme: dark)')

function saved(): ThemeMode {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : 'auto'
  } catch {
    return 'auto'
  }
}

function apply(mode: ThemeMode) {
  const dark = mode === 'dark' || (mode === 'auto' && system.matches)
  const root = document.documentElement
  root.classList.toggle('dark', dark)
  root.style.colorScheme = dark ? 'dark' : 'light'
  // The phone's address bar matches the header.
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1f2937' : '#ffffff')
}

export const useTheme = create<{ mode: ThemeMode }>(() => ({ mode: saved() }))

export function setTheme(mode: ThemeMode) {
  try {
    if (mode === 'auto') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, mode)
  } catch { /* private mode: applies until reload */ }
  useTheme.setState({ mode })
  apply(mode)
}

/** Call once at startup. */
export function initTheme() {
  apply(useTheme.getState().mode)
  system.addEventListener('change', () => {
    if (useTheme.getState().mode === 'auto') apply('auto')
  })
}
