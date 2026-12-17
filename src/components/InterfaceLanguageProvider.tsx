import type { ReactNode } from 'react'
import { InterfaceLanguageContext, type InterfaceLanguage } from '../i18n'

export function InterfaceLanguageProvider({
  language,
  children,
}: {
  language: InterfaceLanguage
  children: ReactNode
}) {
  return (
    <InterfaceLanguageContext.Provider value={language}>
      {children}
    </InterfaceLanguageContext.Provider>
  )
}
