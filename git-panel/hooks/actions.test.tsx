import { expect, mock, test } from 'claude-code/testing'

// The test environment has timers; its type library does not name them.
declare const setTimeout: (run: () => void, ms: number) => unknown

const pane = (surface: 'terminal' | 'desktop') =>
  ({
    plugin: 'git-panel',
    component: 'Pane',
    requestId: 'git-panel',
    surface,
    props: {
      title: 'Git',
      isFocused: false,
      bodyColumns: 80,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 80 },
      view: {},
    },
  }) as const

type State = { ran: string[]; stdins: string[]; clean?: boolean; staged?: string; files?: Record<string, string>; status?: string }

const ok = (stdout: string) => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

/** A fake git with one changed file (or none, when `clean`) and one commit. */
function wire(on: any, state: State) {
  on('process.run', (_: unknown, e: any) => {
    if (e.init?.stdin) state.stdins.push(e.init.stdin)
    const args = (e.argv as string[]).filter(a => a !== '-c' && a !== 'core.quotepath=false').slice(1)
    const cmd = args.join(' ')
    state.ran.push(`${e.argv[0]} ${cmd}`)
    if (e.argv[0] === 'gh') return { value: { exitCode: 1, stdout: '', stderr: 'no', isStdoutTruncated: false, isStderrTruncated: false } }
    if (cmd.startsWith('rev-parse --show-toplevel')) return ok('C:/repo\n')
    if (cmd.startsWith('remote get-url origin')) return ok('https://github.com/nasr0000/n-todo-monorepo.git\n')
    if (cmd.startsWith('status') && state.status) return ok(state.status)
    if (cmd.startsWith('status'))
      return ok(state.clean ? '## master...origin/master\n' : '## master...origin/master\n M src/app/page.tsx\n')
    if (cmd.startsWith('log -1') && cmd.endsWith('@{u}')) return ok('abc1234\x1f22.11 19:33\x1ffeat: что-то\n')
    // The upstream branch's reflog: the one commit reached GitHub at 22.11 19:40.
    if (cmd.startsWith('rev-parse --symbolic-full-name @{u}')) return ok('refs/remotes/origin/master\n')
    if (cmd.startsWith('reflog show')) return ok('abc1234ffffffffffffffffffffffffffffffff\x1forigin/master@{22.11 19:40}\n')
    if (cmd.startsWith('log')) {
      // A search that does not match the one commit finds nothing.
      const grep = /--grep=(\S+)/.exec(cmd)?.[1]
      if (grep && !'feat: что-то'.toLowerCase().includes(grep.toLowerCase())) return ok('')
      return ok(
        '\x1eabc1234\x1f22.11 19:33\x1ffeat: что-то\x1fHEAD -> master, tag: v1.0.0, origin/master\n\n 1 file changed, 5 insertions(+), 2 deletions(-)\n',
      )
    }
    if (cmd.startsWith('tag --list')) return ok('v1.0.0\n')
    if (cmd.startsWith('show -s --format=%B abc1234')) return ok('feat: что-то\n')
    if (cmd.startsWith('show --no-color --numstat')) return ok('5\t2\tsrc/lib/a.ts\n')
    if (cmd.startsWith('show :')) return ok(state.files?.[cmd.slice(6)] ?? '')
    if (cmd.startsWith('diff --cached --name-only')) return ok(state.staged ?? (state.clean ? '' : 'src/app/page.tsx\n'))
    return ok('')
  })
  on('command.register', () => ({ value: { command: 'git' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
}

async function start($: any, on: any, surface: 'terminal' | 'desktop', state: State) {
  wire(on, state)
  await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })
  await new Promise<void>(r => setTimeout(r, 200)) // the panel reads git after the session starts
  return $.ui.mount(pane(surface))
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`sending shows the message to check and edit first (${surface})`, async ($, on) => {
    const state: State = { ran: [], stdins: [] }
    const ui = await start($, on, surface, state)

    await ui.input({ key: 'message', text: 'fix: моё описание', kind: 'change' })
    await ui.press({ key: 'send' })
    // Nothing is committed yet: the message waits to be checked.
    expect(state.ran.some(c => c.startsWith('git commit'))).toBe(false)
    expect(await ui.find({ type: 'Text', text: /Проверьте описание/ })).toBeDefined()

    await ui.input({ key: 'review-message', text: 'fix: исправленное описание', kind: 'change' })
    await ui.press({ key: 'review-confirm' })
    expect(state.ran.some(c => c.startsWith('git commit'))).toBe(true)
    expect(state.stdins).toContain('fix: исправленное описание\n')
    expect(state.ran.some(c => c.startsWith('git push'))).toBe(true)
    // No bright «sent» note is left behind: the lasting line names what GitHub holds.
    expect(await ui.find({ type: 'Text', text: /^Отправлено в GitHub/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /Последнее в GitHub · 22\.11 19:33/ })).toBeDefined()
    // In the history, a sent commit says when it reached GitHub.
    expect(await ui.find({ type: 'Text', text: /в GitHub 22\.11 19:40/ })).toBeDefined()
    await ui.unmount()
  })

  test(`cancelling the check commits nothing (${surface})`, async ($, on) => {
    const state: State = { ran: [], stdins: [] }
    const ui = await start($, on, surface, state)
    await ui.input({ key: 'message', text: 'chore: x', kind: 'change' })
    await ui.press({ key: 'send' })
    await ui.press({ key: 'review-cancel' })
    expect(state.ran.some(c => c.startsWith('git commit'))).toBe(false)
    expect(state.ran).toContain('git reset -q')
    await ui.unmount()
  })

  test(`a file goes back as it was only after a second press (${surface})`, async ($, on) => {
    const state: State = { ran: [], stdins: [] }
    const ui = await start($, on, surface, state)
    await ui.press({ key: 'discard:src/app/page.tsx' })
    expect(state.ran.some(c => c.startsWith('git restore'))).toBe(false)
    await ui.press({ key: 'discard:src/app/page.tsx:yes' })
    expect(state.ran).toContain('git restore --source=HEAD --staged --worktree -- src/app/page.tsx')
    await ui.unmount()
  })

  test(`a file and the whole project go back to a commit (${surface})`, async ($, on) => {
    const state: State = { ran: [], stdins: [], clean: true }
    const ui = await start($, on, surface, state)
    await ui.press({ key: 'commit-btn:abc1234' })

    // No restore button on a file until it is opened as «Было / Стало».
    expect(await ui.find({ key: 'restore:abc1234:src/lib/a.ts' })).toBeUndefined()
    await ui.press({ key: 'cfile-btn:abc1234:src/lib/a.ts' })
    await ui.press({ key: 'restore:abc1234:src/lib/a.ts' })
    await ui.press({ key: 'restore:abc1234:src/lib/a.ts:yes' })
    expect(state.ran).toContain('git restore --source=abc1234 --staged --worktree -- src/lib/a.ts')

    await ui.press({ key: 'rollback:abc1234' })
    await ui.press({ key: 'rollback:abc1234:yes' })
    expect(state.ran).toContain('git restore --source=abc1234 --staged --worktree -- .')
    // A rollback only changes files: nothing is committed or pushed by it.
    expect(state.ran.some(c => c.startsWith('git commit') || c.startsWith('git push'))).toBe(false)
    await ui.unmount()
  })

  test(`history search finds commits by their message (${surface})`, async ($, on) => {
    const clock = mock.clock(on)
    const state: State = { ran: [], stdins: [] }
    const ui = await start($, on, surface, state)
    await clock.advance(1000)
    // Typed fast, letter by letter: git is asked once, for the whole word, after a pause.
    const before = state.ran.length
    for (const text of ['н', 'не', 'нет', 'нет-такого']) {
      await ui.input({ key: 'history-search', text, kind: 'change' })
      await clock.advance(50)
    }
    expect(state.ran.slice(before).some(c => c.includes('--grep='))).toBe(false)
    await clock.advance(300)
    const greps = state.ran.slice(before).filter(c => c.includes('--grep='))
    expect(greps).toHaveLength(1)
    expect(greps[0]).toContain('--grep=нет-такого')
    expect(greps[0]).toContain('-i')
    // Only the history is read again, not the status of every file.
    expect(state.ran.slice(before).some(c => c.startsWith('git status'))).toBe(false)
    expect(await ui.find({ type: 'Text', text: /Ничего не нашлось/ })).toBeDefined()
    await ui.input({ key: 'history-search', text: 'что', kind: 'change' })
    await clock.advance(300)
    expect(await ui.find({ type: 'Text', text: /Найдено: 1/ })).toBeDefined()
    await ui.press({ key: 'history-search-clear' })
    expect(await ui.find({ type: 'Text', text: /Найдено/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`a commit shows its version, and a new one is set and sent (${surface})`, async ($, on) => {
    const state: State = { ran: [], stdins: [] }
    const ui = await start($, on, surface, state)
    expect(await ui.find({ type: 'Text', text: /v1\.0\.0/ })).toBeDefined()

    await ui.press({ key: 'commit-btn:abc1234' })
    await ui.press({ key: 'tag:abc1234' })
    // The next version is suggested from the newest one.
    await ui.press({ key: 'tag:abc1234:yes' })
    expect(state.ran).toContain('git tag -a v1.0.1 -m v1.0.1 abc1234')
    expect(state.ran).toContain('git push origin refs/tags/v1.0.1')
    await ui.unmount()
  })

  test(`a rollback is refused while there are unsent changes (${surface})`, async ($, on) => {
    const state: State = { ran: [], stdins: [] }
    const ui = await start($, on, surface, state)
    await ui.press({ key: 'commit-btn:abc1234' })
    await ui.press({ key: 'rollback:abc1234' })
    await ui.press({ key: 'rollback:abc1234:yes' })
    expect(state.ran.some(c => c.startsWith('git restore --source=abc1234'))).toBe(false)
    expect(await ui.find({ type: 'Text', text: /Сначала отправьте или верните/ })).toBeDefined()
    await ui.unmount()
  })

  test(`the file changed last is on top of «Изменения» (${surface})`, async ($, on) => {
    const state: State = {
      ran: [],
      stdins: [],
      status: '## master...origin/master\n M a/old.ts\n M b/newest.ts\n D c/gone.ts\n M d/middle.ts\n',
    }
    const times: Record<string, number> = { 'a/old.ts': 1000, 'b/newest.ts': 3000, 'd/middle.ts': 2000 }
    on('fs.stat', (_: unknown, e: any) => {
      const t = times[String(e.path).split('\\').join('/').replace('C:/repo/', '')]
      return t ? { value: { kind: 'file', size: 1, mtimeMs: t, isLink: false } } : { deny: 'ENOENT' }
    })
    const ui = await start($, on, surface, state)
    const order = (await ui.findAll({ type: 'Button' }))
      .map((b: { key?: string }): string => b.key ?? '')
      .filter((k: string) => k.startsWith('file-btn:'))
      .map((k: string) => k.slice('file-btn:'.length))
    // Newest first; a deleted file, with no time, last.
    expect(order).toEqual(['b/newest.ts', 'd/middle.ts', 'a/old.ts', 'c/gone.ts'])
    await ui.unmount()
  })

  test(`an opened commit offers to copy its number (${surface})`, async ($, on) => {
    const state: State = { ran: [], stdins: [] }
    const ui = await start($, on, surface, state)
    // Closed, the commit's line is plain text; the copy is among its actions once open.
    expect(await ui.find({ key: 'copy:abc1234' })).toBeUndefined()
    await ui.press({ key: 'commit-btn:abc1234' })
    await ui.press({ key: 'copy:abc1234' })
    // The surface here has no clipboard of its own: Windows' clip takes the number.
    expect(state.ran).toContain('clip ')
    expect(state.stdins).toContain('abc1234')
    await ui.unmount()
  })

  test(`a long list of changes opens in full on a press (${surface})`, async ($, on) => {
    const many = Array.from({ length: 40 }, (_, i) => ` M src/f${i}.ts`).join('\n')
    const state: State = { ran: [], stdins: [], status: `## master...origin/master\n${many}\n` }
    const ui = await start($, on, surface, state)
    expect(await ui.find({ key: 'file-btn:src/f39.ts' })).toBeUndefined()
    await ui.press({ key: 'files-more' })
    expect(await ui.find({ key: 'file-btn:src/f39.ts' })).toBeDefined()
    expect(await ui.find({ type: 'Button', text: /Свернуть/ })).toBeDefined()
    await ui.press({ key: 'files-more' })
    expect(await ui.find({ key: 'file-btn:src/f39.ts' })).toBeUndefined()
    await ui.unmount()
  })

  test(`a settings template (.env.example) is sent unless it holds a real key (${surface})`, async ($, on) => {
    const state: State = {
      ran: [],
      stdins: [],
      staged: 'src/app/page.tsx\n.env.example\n',
      files: { '.env.example': 'VITE_FIREBASE_API_KEY=\nVITE_FIREBASE_PROJECT_ID=your-project-id\n' },
    }
    const ui = await start($, on, surface, state)
    await ui.input({ key: 'message', text: 'feat: каркас', kind: 'change' })
    await ui.press({ key: 'send' })
    expect(await ui.find({ type: 'Text', text: /Остановлено/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /Проверьте описание/ })).toBeDefined()
    await ui.press({ key: 'review-cancel' })

    // The same template with a real-looking Firebase key is stopped.
    state.files!['.env.example'] = 'VITE_FIREBASE_API_KEY=AIzaSyA1234567890abcdefghijklmnopqrstu\n'
    await ui.press({ key: 'send' })
    expect(await ui.find({ type: 'Text', text: /Остановлено.*\.env\.example/ })).toBeDefined()

    // A real .env is always stopped.
    state.staged = '.env\n'
    await ui.press({ key: 'send' })
    expect(await ui.find({ type: 'Text', text: /Остановлено.*\.env\b/ })).toBeDefined()
    await ui.unmount()
  })
}
