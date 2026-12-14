import confetti from 'canvas-confetti'

export function createConfettiBurst() {
  let lastBurst = -Infinity
  return () => {
    const now = performance.now()
    if (now - lastBurst < 350)
      return
    lastBurst = now

    const options: confetti.Options = {
      colors: ['#f44336', '#e91e63', '#9c27b0', '#3f51b5', '#2196f3', '#00bcd4', '#4caf50', '#ffeb3b', '#ff9800', '#ff5722'],
      shapes: ['square', 'circle'],
      particleCount: 200,
      startVelocity: 45,
      spread: 90,
      decay: 0.96,
      gravity: 1.1,
      scalar: 2.4,
      ticks: 120,
      zIndex: 2000,
      drift: 1.2,
      disableForReducedMotion: true,
    }
    void confetti({ ...options, angle: 60, origin: { x: 0, y: 1 } })
    void confetti({ ...options, angle: 100, origin: { x: 1, y: 1 } })
  }
}
