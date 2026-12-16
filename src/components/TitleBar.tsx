import { getCurrentWindow } from '@tauri-apps/api/window'
import { Icon } from './Icon'

export function TitleBar() {
  const window = getCurrentWindow()

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-name" data-tauri-drag-region>
        <span className="titlebar-glyph">M</span>
        <span>Murmur</span>
      </div>
      <div className="window-controls">
        <button type="button" onClick={() => void window.minimize()} aria-label="Minimize">
          <Icon name="minimize" size={15} />
        </button>
        <button type="button" onClick={() => void window.toggleMaximize()} aria-label="Toggle maximize">
          <Icon name="maximize" size={15} />
        </button>
        <button type="button" className="window-close" onClick={() => void window.hide()} aria-label="Close to tray">
          <Icon name="close" size={15} />
        </button>
      </div>
    </header>
  )
}
