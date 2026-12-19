import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { isTauri } from '@tauri-apps/api/core'
import '@fontsource/caveat/600.css'
import './index.css'
import App from './App.tsx'
import { writeOverlayDiagnostic } from './commands/runtime'

/**
 * Unhandled script failures would otherwise leave a blank window with no trace.
 * Report them to the console and, inside the desktop app, to the persistent log.
 */
function reportUnhandledFailure(source: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`[murmur] ${source}: ${message}`)
  if (isTauri()) {
    writeOverlayDiagnostic(`${source}: ${message}`)
  }
}

window.addEventListener('error', (event) => {
  reportUnhandledFailure('window.error', event.error ?? event.message)
})
window.addEventListener('unhandledrejection', (event) => {
  reportUnhandledFailure('unhandledrejection', event.reason)
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
