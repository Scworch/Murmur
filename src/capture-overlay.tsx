import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './App.css'
import { CaptureOverlay } from './components/CaptureOverlay'

const rootElement = document.getElementById('root')

if (!rootElement) {
  throw new Error('Could not find the capture overlay root element.')
}

createRoot(rootElement).render(
  <StrictMode>
    <CaptureOverlay />
  </StrictMode>,
)
