declare global {
  interface Window {
    __voiceMic?: 'deny'
  }
}

// Installed once per context, before any page. The switch is read per call.
export function installMicrophone(): void {
  navigator.mediaDevices.getUserMedia = async () => {
    if (window.__voiceMic === 'deny') throw new DOMException('denied', 'NotAllowedError')
    const context = new AudioContext()
    const oscillator = context.createOscillator()
    const destination = context.createMediaStreamDestination()
    oscillator.connect(destination)
    oscillator.start()
    for (const track of destination.stream.getTracks()) {
      const stop = track.stop.bind(track)
      track.stop = () => {
        stop()
        if (context.state !== 'closed') {
          oscillator.stop()
          void context.close()
        }
      }
    }
    return destination.stream
  }
}
