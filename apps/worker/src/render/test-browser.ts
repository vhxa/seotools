import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { Socket } from 'node:net'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import puppeteer, { type Browser } from 'puppeteer-core'

/** For tests: the local headless shell, and browsers that never outlive the test that used them. */

// headless-shell applies the WebRTC switch; full Chrome ignores this content-shell flag.
const shellDirectory = chromium
  .executablePath()
  .replace(/chromium-(\d+)[/\\].*$/, 'chromium_headless_shell-$1')
const executable = existsSync(shellDirectory)
  ? readdirSync(shellDirectory, { recursive: true }).find(
      (path) =>
        typeof path === 'string' && /(?:^|[/\\])chrome-headless-shell(?:\.exe)?$/.test(path),
    )
  : undefined
export const executablePath = typeof executable === 'string' ? join(shellDirectory, executable) : ''
/** Browser tests skip without it: `pnpm exec playwright install chromium` provides it. */
export const hasHeadlessShell = !!executablePath && existsSync(executablePath)

/** The switches that make a local shell as isolated as the browser container. */
export const isolatedArgs = (port = 0) => [
  `--remote-debugging-port=${port}`,
  '--no-sandbox',
  '--site-per-process',
  '--proxy-server=http://127.0.0.1:9',
  '--proxy-bypass-list=<-loopback>',
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
]

const CLOSE_TIMEOUT_MS = 5000
const running = new Set<Browser>()
let closings = 0

/** The browser and its renderers: Puppeteer starts it as the leader of its own process group. */
function killGroup(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  try {
    if (process.platform === 'win32') child.kill('SIGKILL')
    else process.kill(-child.pid, 'SIGKILL')
  } catch {
    // Already gone.
  }
}

/**
 * Runs `script` once this process is gone, however it ended: a shell reads a pipe only this process
 * holds, and goes on when that pipe closes. Exit and signal handlers, which Puppeteer and a test's
 * `finally` rely on, never run when a process is killed outright (SIGKILL, which Vitest sends a
 * worker that has not stopped 500 ms after SIGTERM, or a crash). POSIX only. Returns the way to
 * call it off, for when there is nothing left to clean up.
 */
function onceThisProcessEnds(script: string, ...args: string[]): () => void {
  if (process.platform === 'win32') return () => {}
  const watchdog = spawn(
    '/bin/sh',
    ['-c', `cat >/dev/null; ${script}`, ...args],
    // Its own group, so that a Ctrl-C in the terminal does not end it before it has acted.
    { detached: true, stdio: ['pipe', 'ignore', 'ignore'] },
  )
  watchdog.unref()
  if (watchdog.stdin instanceof Socket) watchdog.stdin.unref()
  return () => {
    watchdog.kill('SIGKILL')
  }
}

/** Without this the browser stayed running, owned by init, with its process group. */
function watch(child: ChildProcess) {
  if (!child.pid) return
  const callOff = onceThisProcessEnds('kill -9 -"$0" 2>/dev/null', String(child.pid))
  // Nothing left to kill: the pid could be another process's by the time this one ends.
  child.once('exit', callOff)
}

/**
 * For a test that runs browsers in Docker: removes the network `network` and the containers named
 * `<network>-…` if the test process ends first. Call it before creating them, and call what it
 * returns once the test has removed them itself.
 */
export const removeDockerBrowsersOnceThisProcessEnds = (docker: string, network: string) =>
  onceThisProcessEnds(
    'for c in $("$0" ps -aq --filter "name=^$1-"); do "$0" rm -f "$c"; done; "$0" network rm "$1"',
    docker,
    network,
  )

async function end(browser: Browser) {
  const child = browser.process()!
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      browser.close(),
      new Promise((resolve) => (timer = setTimeout(resolve, CLOSE_TIMEOUT_MS))),
    ])
  } catch {
    // A browser that cannot be asked to close is killed below.
  } finally {
    clearTimeout(timer)
    killGroup(child)
  }
}

/** `puppeteer.launch` of the headless shell, closed by `closeTestBrowsers`. */
export async function launchTestBrowser(args: readonly string[]): Promise<Browser> {
  const before = closings
  const browser = await puppeteer.launch({ executablePath, headless: true, args: [...args] })
  watch(browser.process()!)
  if (before !== closings) {
    // A hook or test that timed out goes on running: nothing would close this browser.
    await end(browser)
    throw new Error('The test browsers were closed while this one was starting')
  }
  running.add(browser)
  browser.process()!.once('exit', () => running.delete(browser))
  return browser
}

/** Closes every browser still running, whatever state it is in. For `afterAll`. */
export async function closeTestBrowsers() {
  closings++
  const open = [...running]
  running.clear()
  await Promise.all(open.map(end))
}
