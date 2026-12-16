interface IconProps {
  name: 'home' | 'sessions' | 'settings' | 'mic' | 'spark' | 'minimize' | 'maximize' | 'close' | 'record' | 'stop'
  size?: number
}

export function Icon({ name, size = 18 }: IconProps) {
  const paths: Record<IconProps['name'], string> = {
    home: 'M3 11.5 12 4l9 7.5M5.5 10v9h13v-9M9 19v-5h6v5',
    sessions: 'M4 5h16v14H4zM8 9h8M8 13h5',
    settings: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM19 12l2-1-2-3-2 1a8 8 0 0 0-2-1l-.5-2h-5L9 8a8 8 0 0 0-2 1l-2-1-2 3 2 1a8 8 0 0 0 0 2l-2 1 2 3 2-1a8 8 0 0 0 2 1l.5 2h5l.5-2a8 8 0 0 0 2-1l2 1 2-3-2-1a8 8 0 0 0 0-2Z',
    mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5.5 11.5V12a6.5 6.5 0 0 0 13 0v-.5M12 18.5V22M8.5 22h7',
    spark: 'm12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3ZM19 17l.7 2.3L22 20l-2.3.7L19 23l-.7-2.3L16 20l2.3-.7L19 17Z',
    minimize: 'M6 12h12',
    maximize: 'M7 7h10v10H7z',
    close: 'm7 7 10 10M17 7 7 17',
    record: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
    stop: 'M8 8h8v8H8z',
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}
