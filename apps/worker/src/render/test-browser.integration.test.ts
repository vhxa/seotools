import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { hasHeadlessShell } from './test-browser'

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// POSIX only: the guard is a shell reading a pipe. SIGKILL is the end no JavaScript handler sees.
it.skipIf(!hasHeadlessShell || process.platform === 'win32')(
  'leaves no browser running when the process that launched it is killed',
  async () => {
    const code = `
      const { launchTestBrowser, isolatedArgs } = await import('./test-browser.ts')
      const browser = await launchTestBrowser(isolatedArgs())
      console.log('PID ' + browser.process().pid)
      setInterval(() => {}, 1000)
    `
    const parent = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', code],
      {
        cwd: fileURLToPath(new URL('.', import.meta.url)),
        stdio: ['ignore', 'pipe', 'ignore'],
        // Should this test stop waiting, the process still ends.
        timeout: 25_000,
        killSignal: 'SIGKILL',
      },
    )
    let pid = 0
    try {
      let output = ''
      for await (const chunk of parent.stdout) {
        output += String(chunk)
        pid = Number(/PID (\d+)\n/.exec(output)?.[1] ?? 0)
        if (pid) break
      }
      expect(pid).toBeGreaterThan(0)
      expect(alive(pid)).toBe(true)
      const exited = once(parent, 'exit')
      parent.kill('SIGKILL')
      await exited
      await expect.poll(() => alive(pid), { timeout: 10_000, interval: 50 }).toBe(false)
    } finally {
      parent.kill('SIGKILL')
      if (pid && alive(pid)) process.kill(-pid, 'SIGKILL')
    }
  },
  30_000,
)
