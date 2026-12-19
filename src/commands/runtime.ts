import { invoke, isTauri } from '@tauri-apps/api/core'
import type { BuildInfo, RuntimeStatus } from '../types'

export async function getBuildInfo(): Promise<BuildInfo> {
  if (!isTauri()) {
    throw new Error('Build information is available only in the Murmur desktop app.')
  }

  return invoke<BuildInfo>('get_build_info')
}

export async function getAutoUpdateSupport(): Promise<boolean> {
  if (!isTauri()) return false
  return invoke<boolean>('get_auto_update_support')
}

export async function getRuntimeStatus(): Promise<RuntimeStatus> {
  if (!isTauri()) {
    throw new Error('Runtime status is available only in the Murmur desktop app.')
  }

  return invoke<RuntimeStatus>('get_runtime_status')
}

export async function configureWindowBehavior(
  closeToTray: boolean,
  minimizeToTray: boolean,
): Promise<void> {
  if (!isTauri()) throw new Error('Window behavior is available only in the Murmur desktop app.')
  await invoke('configure_window_behavior', { closeToTray, minimizeToTray })
}

export async function getStartAtLogin(): Promise<boolean> {
  if (!isTauri()) throw new Error('Startup settings are available only in the Murmur desktop app.')
  return invoke<boolean>('get_start_at_login')
}

export async function setStartAtLogin(enabled: boolean): Promise<boolean> {
  if (!isTauri()) throw new Error('Startup settings are available only in the Murmur desktop app.')
  return invoke<boolean>('set_start_at_login', { enabled })
}

export async function toggleCaptureOverlay(): Promise<void> {
  if (!isTauri()) throw new Error('The capture overlay is available only in the Murmur desktop app.')
  await invoke('toggle_capture_overlay')
}

export async function closeCaptureOverlay(): Promise<void> {
  if (!isTauri()) throw new Error('The capture overlay is available only in the Murmur desktop app.')
  await invoke('close_capture_overlay')
}

/** Best-effort diagnostic trail for overlay/capture problems; never throws to callers. */
export function writeOverlayDiagnostic(message: string): void {
  if (!isTauri()) return
  void invoke('write_capture_overlay_diagnostic', { message }).catch(() => undefined)
}
