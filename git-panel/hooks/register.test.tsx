import { expect, test } from 'claude-code/testing'

// The test environment has timers; its type library does not name them.
declare const setTimeout: (run: () => void, ms: number) => unknown

const pane = (requestId: string, surface: 'terminal' | 'desktop') =>
  ({
    plugin: 'git-panel',
    component: 'Pane',
    requestId,
    surface,
    props: {
      title: 'Git',
      isFocused: false,
      bodyColumns: 80,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 60 },
      view: {},
    },
  }) as const

const LONG_SUBJECT =
  'feat(bookmarks): надёжные иконки закладок и загрузка своей иконки — очень длинное название'

type Run = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean }
const ok = (stdout: string): { value: Run } => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})
const fail = (stderr = 'fatal'): { value: Run } => ({
  value: { exitCode: 128, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

/** A fake git and gh. `state.hasRepo` flips when the panel runs `git init`. */
function fakeTools(state: { hasRepo: boolean; ran: string[] }) {
  return (argv: readonly string[]) => {
    const tool = argv[0]
    const args = argv.filter(a => a !== '-c' && a !== 'core.quotepath=false').slice(1)
    const cmd = args.join(' ')
    state.ran.push(`${tool} ${cmd}`)
    if (tool === 'gh') return fail('gh: not logged in')
    if (cmd.startsWith('init')) {
      state.hasRepo = true
      return ok('Initialized empty Git repository\n')
    }
    if (cmd.startsWith('rev-parse --show-toplevel')) return state.hasRepo ? ok('C:/repo\n') : fail('not a git repository')
    if (cmd.startsWith('remote get-url origin')) return ok('https://github.com/nasr0000/n-todo-monorepo.git\n')
    if (cmd.startsWith('status') && (state as any).clean) return ok('## master...origin/master\n')
    if (cmd.startsWith('status'))
      return ok('## master...origin/master [behind 1]\n M src/app/page.tsx\n?? .claude/launch.json\n')
    if (cmd.startsWith('rev-list')) return ok('')
    if (cmd.startsWith('log -1') && cmd.endsWith('@{u}')) return ok('abc1234\x1f22.11 19:33\x1fпрошлая отправка\n')
    if (cmd.startsWith('log'))
      return ok(`\x1eabc1234\x1f22.11 19:33\x1f${LONG_SUBJECT}\n\n 1 file changed, 5 insertions(+), 2 deletions(-)\n`)
    if (cmd.startsWith('diff --no-color -U3 HEAD -- src/app/page.tsx'))
      return ok('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -9,3 +9,3 @@\n context\n-old line\n+new line\n tail\n')
    if (cmd.startsWith('show -s --format=%B abc1234') && (state as any).tabBody)
      return ok(`${LONG_SUBJECT}\n\n\t- пункт с табуляцией\r\n`)
    if (cmd.startsWith('show -s --format=%B abc1234')) return ok(`${LONG_SUBJECT}\n\n- пункт первый\n`)
    if (cmd.startsWith('show --no-color --numstat')) return ok('5\t2\tsrc/components/BookmarkFavicon.tsx\n')
    if (cmd.startsWith('show --no-color -U3 --format= abc1234 -- src/components/BookmarkFavicon.tsx'))
      return ok('@@ -1,1 +1,1 @@\n-const x = 0\n+export const x = 1\n')
    if (cmd.startsWith('diff --cached --name-only')) return ok('src/app/page.tsx\n')
    return ok('')
  }
}

function wire(on: any, state: { hasRepo: boolean; ran: string[] }) {
  on('process.run', (_: unknown, e: any) => {
    if (e.init?.stdin) (state as any).stdins?.push(e.init.stdin)
    ;(state as any).cwds?.push(e.init?.cwd ?? '')
    return fakeTools(state)(e.argv)
  })
  on('command.register', () => ({ value: { command: 'git' } }))
  on('ui.open', (_: unknown, e: any) => { (state as any).opened?.push(e.id); return { value: { isPlaced: true } } })
  on('fs.exists', () => ({ value: false }))
  on('fs.write', (_: unknown, e: any) => { (state as any).writes?.push(e); return { value: undefined } })
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: 'C:/data' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`history is colourful and a file opens as «Было / Стало» (${surface})`, async ($, on) => {
    const state = { hasRepo: true, ran: [] as string[], writes: [] as any[] }
    wire(on, state)
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })

    const ui = await $.ui.mount(pane('git-panel', surface))

    // Header: the GitHub repository, and a pull button since GitHub is ahead.
    expect(await ui.find({ type: 'Text', text: /не отправлено|новое в GitHub: 1/ })).toBeDefined()
    // History: full subject, repository name, lines added and removed.
    // The title is drawn whole, in pressable lines.
    expect(await ui.find({ key: 'commit-btn:abc1234' })).toBeDefined()
    // A press on the title opens the commit, and again closes it.
    await ui.press({ key: 'commit-btn:abc1234' })
    expect(await ui.find({ type: 'Text', text: /пункт первый/ })).toBeDefined()
    await ui.press({ key: 'commit-btn:abc1234' })
    expect(await ui.find({ type: 'Text', text: /пункт первый/ })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /\+5/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /−2/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /nasr0000\/n-todo-monorepo/ })).toBeDefined()
    // Nothing is hidden: a new file is listed on its own, like any other change
    // (what must stay out of git is .gitignore's job, not the panel's).
    expect(await ui.find({ type: 'Button', text: /launch\.json/ })).toBeDefined()

    // Press the changed file: the side window shows before and after.
    await ui.press({ key: 'file-btn:src/app/page.tsx' })
    const side = await $.ui.mount(pane('git-panel-diff', surface))
    expect(await side.find({ type: 'Text', text: /^Было$/ })).toBeDefined()
    expect(await side.find({ type: 'Text', text: /^Стало$/ })).toBeDefined()
    expect(await side.find({ type: 'Text', text: /old line/ })).toBeDefined()
    expect(await side.find({ type: 'Text', text: /new line/ })).toBeDefined()
    expect(await side.find({ type: 'Text', text: /строка 9/ })).toBeDefined()
    await side.unmount()

    // And it opens as a window of its own: a page with both columns, shown by Edge.
    const page = (state as any).writes.filter((w: any) => String(w.path).endsWith('diff-view.html')).at(-1)
    expect(String(page?.text)).toContain('Было')
    expect(String(page?.text)).toContain('old line')
    expect(String(page?.text)).toContain('new line')
    expect(state.ran.some(c => c.includes('msedge') && c.includes('--app='))).toBe(true)

    // Press the commit, then a file in it: the side window shows that commit's change.
    await ui.press({ key: 'commit-btn:abc1234' })
    expect(await ui.find({ type: 'Text', text: /пункт первый/ })).toBeDefined()
    await ui.press({ key: 'cfile-btn:abc1234:src/components/BookmarkFavicon.tsx' })
    const side2 = await $.ui.mount(pane('git-panel-diff', surface))
    expect(await side2.find({ type: 'Text', text: /export const x = 1/ })).toBeDefined()
    expect(await side2.find({ type: 'Text', text: /const x = 0/ })).toBeDefined()
    await side2.unmount()

    await ui.unmount()
  })

  test(`a folder with no git offers to create a repository (${surface})`, async ($, on) => {
    const state = { hasRepo: false, ran: [] as string[] }
    wire(on, state)
    await $.session.start({ cwd: 'C:/DATA/new-project', surface, isInteractive: true })
    await new Promise<void>(r => setTimeout(r, 200)) // the panel reads git after the session starts

    const ui = await $.ui.mount(pane('git-panel', surface))
    expect(await ui.find({ type: 'Text', text: /ещё не в git/ })).toBeDefined()

    await ui.press({ key: 'create' })
    expect(state.ran.some(c => c.startsWith('git init'))).toBe(true)
    expect(state.ran.some(c => c.startsWith('git commit'))).toBe(true)
    await ui.unmount()
  })

  test(`💬 under a changed block in the side pane writes its note, asked once (${surface})`, async ($, on) => {
    const state = { hasRepo: true, ran: [] as string[], writes: [] as any[] }
    wire(on, state)
    const asks: any[] = []
    on('model.complete', (_: unknown, e: any) => {
      asks.push(e)
      return { value: { isAnswered: true, text: 'Старую строку заменили новой.', usage: {} } } as any
    })
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })
    const ui = await $.ui.mount(pane('git-panel', surface))
    // The file lists carry no 💬: the button sits under each block of the diff.
    await ui.press({ key: 'file-btn:src/app/page.tsx' })
    expect(await ui.find({ key: 'explain:src/app/page.tsx' })).toBeUndefined()

    const side = await $.ui.mount(pane('git-panel-diff', surface))
    await side.press({ key: 'explain-b:0' })
    expect(asks).toHaveLength(1)
    expect(asks[0].model).toBe('haiku')
    expect(String(asks[0].prompt)).toContain('+ new line')
    expect(await side.find({ type: 'Text', text: /Старую строку заменили новой/ })).toBeDefined()
    expect(await side.find({ key: 'explain-b:0' })).toBeUndefined()

    // Opened again: the note is there at once, with no second question.
    await ui.press({ key: 'file-btn:src/app/page.tsx' })
    expect(await side.find({ type: 'Text', text: /Старую строку заменили новой/ })).toBeDefined()
    expect(asks).toHaveLength(1)
    await side.unmount()
    await ui.unmount()
  })

  test(`the window has 💬 under each block, and its press reaches the plugin (${surface})`, async ($, on) => {
    const state = { hasRepo: true, ran: [] as string[], writes: [] as any[] }
    wire(on, state)
    on('model.complete', () => ({ value: { isAnswered: true, text: 'Пояснение блока.', usage: {} } }) as any)
    // A stand-in for the PowerShell listener. Its first run says ready and ends; the
    // next (the listener started again) says ready and passes on a press of block 0.
    let pressLine = ''
    on('process.spawn', async function* (_: unknown, e: any) {
      if (!String(e.argv?.join(' ')).includes('explain-bridge.ps1')) return { value: { code: 1, signal: null } }
      yield { stream: 'stdout', text: 'READY 50123\n' }
      if (pressLine) {
        const line = pressLine
        pressLine = ''
        yield { stream: 'stdout', text: `${line}\n` }
      }
      return { value: { code: 0, signal: null } }
    } as any)
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })
    const ui = await $.ui.mount(pane('git-panel', surface))
    await ui.press({ key: 'file-btn:src/app/page.tsx' })

    const pages = () => (state as any).writes.filter((w: any) => String(w.path).endsWith('diff-view.html'))
    const first = String(pages().at(-1)?.text)
    expect(first).toContain('💬 Объяснить')
    expect(first).toContain('http://localhost:50123/explain?t=')
    const key = JSON.parse(/encodeURIComponent\(("(?:[^"\\]|\\.)*")\)/.exec(first)?.[1] ?? '""')
    expect(key).toContain('src/app/page.tsx')

    pressLine = `EXPLAIN 0 ${key}`
    await ui.press({ key: 'file-btn:src/app/page.tsx' })
    expect(String(pages().at(-1)?.text)).toContain('💬 Пояснение блока.')
    await ui.unmount()
  })

  test(`a session moved out of a spare folder runs git in its new folder (${surface})`, async ($, on) => {
    const cwds: string[] = []
    const state = { hasRepo: false, ran: [] as string[], cwds }
    wire(on, state)
    let now = 'C:\\Users\\testi\\.claude\\spares\\spare-x'
    on('session.cwd', () => ({ value: now }))
    await $.session.start({ cwd: now, surface, isInteractive: true })
    await new Promise<void>(r => setTimeout(r, 200))

    now = 'C:\\DATA\\shops'
    const ui = await $.ui.mount(pane('git-panel', surface))
    await ui.press({ key: 'create' })
    expect(state.ran.some(c => c.startsWith('git init'))).toBe(true)
    expect(cwds.at(-1)).not.toContain('spare-x')
    expect(cwds).toContain('C:\\DATA\\shops')
    await ui.unmount()
  })

  test(`a home folder is never turned into a repository (${surface})`, async ($, on) => {
    const state = { hasRepo: false, ran: [] as string[] }
    wire(on, state)
    await $.session.start({ cwd: 'C:\\Users\\testi', surface, isInteractive: true })
    await new Promise<void>(r => setTimeout(r, 200)) // the panel reads git after the session starts

    const ui = await $.ui.mount(pane('git-panel', surface))
    expect(await ui.find({ type: 'Text', text: /домашняя папка/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', text: /Создать репозиторий/ })).toBeUndefined()
    await ui.unmount()
  })

  test(`a band above the prompt shows the branch and changes, and opens the panel (${surface})`, async ($, on) => {
    const opened: string[] = []
    const state = { hasRepo: true, ran: [] as string[], writes: [] as any[], opened }
    wire(on, state)
    const ranCommands: string[] = []
    on('command.run', (_: unknown, e: any) => {
      ranCommands.push(e.command)
      return { text: '' }
    })
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })

    const band = await $.ui.mount({ plugin: 'git-panel', component: 'AbovePrompt', surface, props: { hasSurvey: false } } as any)
    expect(await band.find({ type: 'Text', text: /master/ })).toBeDefined()
    expect(await band.find({ type: 'Text', text: /2 изменения/ })).toBeDefined()
    opened.length = 0
    await band.press({ key: 'band-open-git' })
    expect(opened).toContain('git-panel')
    // No reload button: the app refuses /reload-plugins from a plugin.
    expect(await band.find({ type: 'Button', text: /↻/ })).toBeUndefined()
    expect(ranCommands).toHaveLength(0)
    await band.unmount()
  })

  test(`the header's restart button puts /reload-plugins in the prompt box (${surface})`, async ($, on) => {
    const state = { hasRepo: true, ran: [] as string[], writes: [] as any[] }
    wire(on, state)
    const ranCommands: string[] = []
    on('command.run', (_: unknown, e: any) => {
      ranCommands.push(e.command)
      return { text: '' }
    })
    let draft = ''
    const fills: string[] = []
    on('prompt.read', () => ({ value: { text: draft, cursor: draft.length } }))
    on('prompt.fill', (_: unknown, e: any) => {
      fills.push(e.text)
      return { isFilled: true }
    })
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })

    const ui = await $.ui.mount(pane('git-panel', surface))
    await ui.press({ key: 'reload-plugin' })
    expect(fills).toEqual(['/reload-plugins'])
    expect(await ui.find({ type: 'Text', text: /Нажмите Enter/ })).toBeDefined()
    // The plugin never runs the command itself: the app refuses that.
    expect(ranCommands).toHaveLength(0)

    // A draft the person is typing is not overwritten.
    draft = 'черновик'
    await ui.press({ key: 'reload-plugin' })
    expect(fills).toHaveLength(1)
    expect(await ui.find({ type: 'Text', text: /уже есть текст/ })).toBeDefined()

    // After the restart (session.start runs again) the hint is gone.
    draft = ''
    await ui.press({ key: 'reload-plugin' })
    expect(await ui.find({ type: 'Text', text: /Нажмите Enter/ })).toBeDefined()
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })
    expect(await ui.find({ type: 'Text', text: /Нажмите Enter/ })).toBeUndefined()
    await ui.unmount()
  })
}



// A tab or a carriage return in what git gives (here an opened commit's message)
// must not make the app refuse the whole pane and leave it blank.
for (const surface of ['terminal', 'desktop'] as const) {
  test(`control characters from git do not blank the pane (${surface})`, async ($, on) => {
    const state = { hasRepo: true, ran: [] as string[], tabBody: true }
    wire(on, state)
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })
    const ui = await $.ui.mount(pane('git-panel', surface))
    await ui.press({ key: 'commit-btn:abc1234' })
    expect(await ui.find({ type: 'Text', text: /пункт с табуляцией/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /не смогла отрисоваться/ })).toBeUndefined()
    await ui.unmount()
  })
}

// The app refuses a pane past 100,000 characters and leaves it blank: a long
// history (here 60 commits with 12 changed files) must be cut to fit.
const okRun = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
for (const surface of ['terminal', 'desktop'] as const) {
  test(`a long history is cut to what the app will draw (${surface})`, async ($, on) => {
    const n = 60
    on('process.run', (_: unknown, e: any) => {
      const cmd = e.argv.filter((a: string) => a !== '-c' && a !== 'core.quotepath=false').slice(1).join(' ')
      if (cmd.startsWith('rev-parse --show-toplevel')) return okRun('C:/repo\n')
      if (cmd.startsWith('remote get-url')) return okRun('https://github.com/a/n-todo-monorepo.git\n')
      if (cmd.startsWith('status')) {
        const files = Array.from({ length: 12 }, (_, i) => ` M apps/desktop/src/modules/crm/components/CRMNotificationsModal${i}.tsx`).join('\n')
        return okRun(`## master...origin/master\n${files}\n`)
      }
      if (cmd.startsWith('log -1 ')) return okRun('abc0000\x1f22.11 19:33\x1fпрошлая\n')
      if (cmd.startsWith('log')) {
        let out = ''
        for (let i = 0; i < n; i++) out += `\x1eabc${String(i).padStart(4, '0')}\x1f22.11 19:33\x1ffeat(fire-do): листание фото в просмотре и меню задачи на телефоне ${i}\x1f${i === 0 ? 'HEAD -> master, origin/master' : ''}\n\n 3 files changed, 50 insertions(+), 20 deletions(-)\n`
        return okRun(out)
      }
      return okRun('')
    })
    on('command.register', () => ({ value: { command: 'git' } }))
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('fs.exists', () => ({ value: false }))
    on('fs.stat', () => ({ deny: 'no file' }))
    on('fs.write', () => ({ value: undefined }))
    on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: 'C:/data' } }))
    on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: 'C:/repo', surface, isInteractive: true })
    const ui = await $.ui.mount({ plugin: 'git-panel', component: 'Pane', requestId: 'git-panel', surface,
      props: { title: 'Git', isFocused: false, bodyColumns: 50, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} } } as any)
    // 60 commits do not fit in one drawing: fewer are shown, and the panel says so.
    expect(await ui.find({ type: 'Text', text: /Показаны \d+ из 60 коммитов/ })).toBeDefined()
    expect(await ui.find({ key: 'commit-btn:abc0000' })).toBeDefined()
    await ui.unmount()
  })
}
