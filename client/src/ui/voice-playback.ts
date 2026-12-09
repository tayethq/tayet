let pauseActive: (() => void) | undefined

export function claimPlayback(pause: () => void) {
  pauseActive?.()
  pauseActive = pause
}

export function releasePlayback(pause: () => void) {
  if (pauseActive === pause) pauseActive = undefined
}

export function voiceTimestamp(seconds: number): string {
  const whole = Math.floor(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}
