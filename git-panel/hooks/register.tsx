import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register, ResolveInput } from 'claude-code'

import type {
  CommitFile,
  CommitView,
  DiffLine,
  GhRepo,
  GitCommit,
  GitConfirm,
  GitFile,
  GitNote,
  GitRemote,
  GitReview,
  GitSetup,
  GitTagDraft,
  GitExplain,
  GitView,
  SideDiff,
  SideRow,
} from '../types'

// Git panel: what changed, one button that commits everything and pushes it,
// the history, and — in a folder with no repository — creating one or
// connecting an existing GitHub repository. Made for one person working
// straight in their main branch: no branches, no pull requests.

const PANE = 'git-panel'
const TITLE = 'Git'
// The "Было / Стало" window: one file's changes in two columns.
const DIFF_PANE = 'git-panel-diff'

const NO_REMOTE: GitRemote = { slug: '', url: '', webUrl: '' }
const NO_PUSHED = { hash: '', date: '', subject: '' }
const EMPTY_VIEW: GitView = {
  lastPushed: NO_PUSHED,
  hasRepo: true,
  folder: '',
  branch: '',
  ahead: 0,
  behind: 0,
  hasUpstream: false,
  remote: NO_REMOTE,
  files: [],
  commits: [],
  error: '',
}
const NO_NOTE: GitNote = { text: '', isError: false }
const NO_SIDE: SideDiff = { source: '', path: '', hash: '', code: '', rows: [], added: 0, removed: 0 }
const NO_COMMIT: CommitView = { hash: '', body: '', files: [], filePath: '', lines: [] }
const NO_SETUP: GitSetup = {
  mode: '',
  ghUser: '',
  ghChecked: false,
  repos: [],
  repoName: '',
  isPrivate: true,
  url: '',
}

const view = atom({ plugin: 'git-panel', key: 'view' } as const, EMPTY_VIEW, { shape: 'view-5' })
const busy = atom({ plugin: 'git-panel', key: 'busy' } as const, '', { shape: 'busy-1' })
const note = atom({ plugin: 'git-panel', key: 'note' } as const, NO_NOTE, { shape: 'note-1' })
const sideDiff = atom({ plugin: 'git-panel', key: 'sideDiff' } as const, NO_SIDE, {
  shape: 'sideDiff-1',
})
const commitView = atom({ plugin: 'git-panel', key: 'commitView' } as const, NO_COMMIT, {
  shape: 'commitView-1',
})
const draft = atom({ plugin: 'git-panel', key: 'draft' } as const, '', { shape: 'draft-1' })
const NO_REVIEW: GitReview = { isOpen: false, message: '', files: 0 }
const NO_CONFIRM: GitConfirm = { kind: '', path: '', hash: '' }
const review = atom({ plugin: 'git-panel', key: 'review' } as const, NO_REVIEW, { shape: 'review-1' })
const confirm = atom({ plugin: 'git-panel', key: 'confirm' } as const, NO_CONFIRM, { shape: 'confirm-1' })
const NO_TAG: GitTagDraft = { hash: '', name: '' }
const query = atom({ plugin: 'git-panel', key: 'query' } as const, '', { shape: 'query-1' })
const tagDraft = atom({ plugin: 'git-panel', key: 'tagDraft' } as const, NO_TAG, { shape: 'tagDraft-1' })
const setup = atom({ plugin: 'git-panel', key: 'setup' } as const, NO_SETUP, { shape: 'setup-1' })
const NO_EXPLAIN: GitExplain = { key: '', notes: [], working: [], error: '' }
const explain = atom({ plugin: 'git-panel', key: 'explain' } as const, NO_EXPLAIN, { shape: 'explain-2' })
const showAllFiles = atom({ plugin: 'git-panel', key: 'showAllFiles' } as const, false, { shape: 'showAll-1' })

// Never sent: files that usually hold keys or passwords.
const SECRET_FILE =
  /(^|\/)\.env(\.|$)|serviceAccountKey|firebase-adminsdk|\.(pem|p12|pfx|key|keystore|jks)$/i

// A template of the settings, meant to be shared: sent, unless it holds a real-looking key.
const ENV_TEMPLATE = /(^|\/)\.env\.(example|sample|template|dist)$/i
// Shapes of real keys: Google/Firebase, OpenAI/Anthropic, GitHub, Slack, AWS, a private key.
const REAL_KEY =
  /AIza[0-9A-Za-z_-]{30,}|\bsk-[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/

const DEFAULT_GITIGNORE = [
  '# Зависимости и сборки',
  'node_modules/',
  'dist/',
  'build/',
  'out/',
  '.next/',
  '',
  '# Ключи и пароли — никогда не отправлять',
  '.env',
  '.env.*',
  '!.env.example',
  '*.pem',
  '*.key',
  'serviceAccountKey*.json',
  '*firebase-adminsdk*.json',
  '',
  '# Служебное',
  '.claude/',
  '.DS_Store',
  'Thumbs.db',
  '*.log',
  '',
].join('\n')

const CODE_NAMES: Record<string, string> = {
  M: 'изменён',
  A: 'добавлен',
  D: 'удалён',
  R: 'переименован',
  C: 'скопирован',
  U: 'конфликт',
  '?': 'новый',
}

// Most lines of one diff drawn in the pane.
const MAX_DIFF_LINES = 400

let repoRoot = ''
let sessionFolder = ''

/**
 * The session's folder as it is now. The desktop app may start a session in a spare
 * folder and then move it to the project's own, so the folder read at session start
 * can be gone: git started there fails with ENOENT.
 */
async function syncFolder($: Engine) {
  try {
    const now = await $.session.cwd()
    if (typeof now === 'string' && now !== '' && now !== sessionFolder) {
      sessionFolder = now
      repoRoot = ''
    }
  } catch {
    // Keep what session.start gave.
  }
  return sessionFolder
}

type Say = (text: string, isError?: boolean) => Promise<unknown>

async function git($: Engine, args: string[], init: { stdin?: string; timeoutMs?: number } = {}) {
  const cwd = repoRoot || sessionFolder
  return $.process.run(['git', '-c', 'core.quotepath=false', ...args], {
    ...(cwd ? { cwd } : {}),
    ...init,
  })
}

async function gh($: Engine, args: string[], timeoutMs = 60_000) {
  const cwd = repoRoot || sessionFolder
  return $.process
    .run(['gh', ...args], { ...(cwd ? { cwd } : {}), timeoutMs })
    .catch(err => ({ exitCode: 127, stdout: '', stderr: String(err) }))
}

function firstLine(text: string) {
  return text.trim().split('\n')[0] ?? ''
}

function folderName(path: string) {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

/** A folder too broad to turn into a repository: a drive root or a home folder. */
function isTooBroad(path: string) {
  const p = path.replace(/[\\/]+$/, '')
  return /^[A-Za-z]:$/.test(p) || /^$/.test(p) || /[\\/]Users[\\/][^\\/]+$/i.test(p) || /^\/home\/[^/]+$/.test(p)
}

function parseRemote(url: string): GitRemote {
  const u = url.trim()
  if (!u) return NO_REMOTE
  const m = /github\.com[:/]+([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(u)
  if (!m) return { slug: u.replace(/^https?:\/\//, ''), url: u, webUrl: /^https?:/.test(u) ? u : '' }
  const slug = `${m[1]}/${m[2]}`
  return { slug, url: u, webUrl: `https://github.com/${slug}` }
}

function parseStatus(out: string) {
  let branch = ''
  let ahead = 0
  let behind = 0
  let hasUpstream = false
  const files: GitFile[] = []
  for (const line of out.split('\n')) {
    if (!line) continue
    if (line.startsWith('## ')) {
      const head = line.slice(3)
      hasUpstream = head.includes('...')
      branch = head.replace(/^No commits yet on /, '').split('...')[0]?.split(' ')[0] ?? ''
      ahead = Number(/ahead (\d+)/.exec(head)?.[1] ?? 0)
      behind = Number(/behind (\d+)/.exec(head)?.[1] ?? 0)
      continue
    }
    const xy = line.slice(0, 2)
    let path = line.slice(3)
    if (path.includes(' -> ')) path = path.split(' -> ')[1] ?? path
    path = path.replace(/^"|"$/g, '')
    const letter = xy === '??' ? '?' : (xy.trim()[0] ?? 'M')
    files.push({ code: letter, path })
  }
  return { branch, ahead, behind, hasUpstream, files }
}

/** `git log --shortstat` records, each led by \x1e. */
function parseLog(out: string, unpushed: Set<string>, hasUpstream: boolean): GitCommit[] {
  return out
    .split('\x1e')
    .map((rec: string) => rec.trim())
    .filter(Boolean)
    .map((rec: string) => {
      const [head = '', ...rest] = rec.split('\n')
      const [hash = '', date = '', subject = '', refs = ''] = head.split('\x1f')
      const stat = rest.join(' ')
      // %D reads e.g. "HEAD -> master, tag: v1.2, origin/master": keep the tags.
      const tags = refs
        .split(',')
        .map((r: string) => r.trim())
        .filter((r: string) => r.startsWith('tag: '))
        .map((r: string) => r.slice(5))
      return {
        hash,
        date,
        subject,
        tags,
        isPushed: hasUpstream && !unpushed.has(hash),
        pushedAt: '',
        files: Number(/(\d+) files? changed/.exec(stat)?.[1] ?? 0),
        added: Number(/(\d+) insertions?\(\+\)/.exec(stat)?.[1] ?? 0),
        removed: Number(/(\d+) deletions?\(-\)/.exec(stat)?.[1] ?? 0),
      }
    })
}

/** Turns `git diff` text into the lines worth showing: hunks, added, removed, context. */
function parseDiff(out: string): DiffLine[] {
  const lines: DiffLine[] = []
  for (const raw of out.split('\n')) {
    if (lines.length >= MAX_DIFF_LINES) {
      lines.push({ kind: 'note', text: `… показаны первые ${MAX_DIFF_LINES} строк` })
      break
    }
    if (
      raw.startsWith('diff --git') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ') ||
      raw.startsWith('new file mode') ||
      raw.startsWith('deleted file mode') ||
      raw.startsWith('similarity index') ||
      raw.startsWith('rename ') ||
      raw.startsWith('\\ No newline')
    ) {
      continue
    }
    if (raw.startsWith('Binary files')) {
      lines.push({ kind: 'note', text: 'Двоичный файл — содержимое не показывается.' })
      continue
    }
    if (raw.startsWith('@@')) {
      const m = /-(\d+)(?:,\d+)? \+(\d+)/.exec(raw)
      const oldStart = Number(m?.[1] ?? 0)
      const newStart = Number(m?.[2] ?? 0)
      lines.push({ kind: 'hunk', text: newStart ? `строка ${newStart}` : '…', oldStart, newStart })
      continue
    }
    if (raw.startsWith('+')) lines.push({ kind: 'add', text: raw.slice(1) })
    else if (raw.startsWith('-')) lines.push({ kind: 'del', text: raw.slice(1) })
    else if (raw.startsWith(' ')) lines.push({ kind: 'ctx', text: raw.slice(1) })
  }
  if (lines.length === 0) lines.push({ kind: 'note', text: 'Изменений в тексте нет.' })
  return lines
}

/**
 * Lays diff lines out in two columns: unchanged lines on both sides, a run of
 * removed lines beside the run of added lines that replaced it, row by row.
 */
function buildSide(lines: DiffLine[]): SideRow[] {
  const rows: SideRow[] = []
  let oldNo = 0
  let newNo = 0
  let dels: string[] = []
  let adds: string[] = []
  const flush = () => {
    const n = Math.max(dels.length, adds.length)
    for (let i = 0; i < n; i++) {
      const hasLeft = i < dels.length
      const hasRight = i < adds.length
      rows.push({
        kind: 'change',
        left: hasLeft ? (dels[i] ?? '') : '',
        right: hasRight ? (adds[i] ?? '') : '',
        leftNo: hasLeft ? oldNo++ : 0,
        rightNo: hasRight ? newNo++ : 0,
      })
    }
    dels = []
    adds = []
  }
  for (const l of lines) {
    if (l.kind === 'del') dels.push(l.text)
    else if (l.kind === 'add') adds.push(l.text)
    else {
      flush()
      if (l.kind === 'hunk') {
        oldNo = l.oldStart ?? 0
        newNo = l.newStart ?? 0
        rows.push({ kind: 'hunk', left: '', right: '', leftNo: oldNo, rightNo: newNo })
      } else if (l.kind === 'ctx') {
        rows.push({ kind: 'same', left: l.text, right: l.text, leftNo: oldNo++, rightNo: newNo++ })
      } else {
        rows.push({ kind: 'note', left: l.text, right: '', leftNo: 0, rightNo: 0 })
      }
    }
  }
  flush()
  return rows
}

function sideOf(source: 'work' | 'commit', path: string, hash: string, code: string, lines: DiffLine[]): SideDiff {
  return {
    source,
    path,
    hash,
    code,
    rows: buildSide(lines),
    added: lines.filter(l => l.kind === 'add').length,
    removed: lines.filter(l => l.kind === 'del').length,
  }
}

async function workingDiff($: Engine, f: GitFile, hasCommits: boolean) {
  if (f.code === '?' || !hasCommits) {
    return git($, ['diff', '--no-color', '--no-index', '--', '/dev/null', f.path])
  }
  return git($, ['diff', '--no-color', '-U3', 'HEAD', '--', f.path])
}

const RELOAD = '/reload-plugins'

/**
 * Restarting the plugin. The app refuses `/reload-plugins` run by a plugin, so the
 * button puts it in the prompt box and the person presses Enter. A draft the person
 * is typing is kept: then the command is only named.
 */
async function reloadPlugin($: Engine) {
  const say = (text: string, isError = false) => update($, note, () => ({ text, isError }))
  const box = await $.prompt.read()
  if (box.text.trim() !== '' && box.text.trim() !== RELOAD) {
    await say(`В поле ввода уже есть текст. Отправьте или сотрите его, затем нажмите «Перезапустить» ещё раз или введите ${RELOAD}.`, true)
    return
  }
  const { isFilled } = await $.prompt.fill({ text: RELOAD, mode: 'replace' })
  await say(isFilled ? `Нажмите Enter в поле ввода — ${RELOAD} перезапустит плагин.` : `Введите ${RELOAD} в чат — плагин перезапустится.`, !isFilled)
}

/**
 * The changed files, the one changed last on top (by the file's time on disk).
 * A deleted file has no time and goes last; the order git gave breaks ties.
 */
async function newestFirst($: Engine, files: GitFile[]): Promise<GitFile[]> {
  if (files.length < 2 || files.length > 500 || !repoRoot) return files
  const times = await Promise.all(
    files.map(f =>
      $.fs
        .stat(`${repoRoot}/${f.path}`)
        .then(s => s.mtimeMs)
        .catch(() => 0),
    ),
  )
  return files
    .map((f, i) => ({ f, t: times[i] ?? 0, i }))
    .sort((a, b) => b.t - a.t || a.i - b.i)
    .map(x => x.f)
}

/**
 * When each commit reached GitHub, as this computer saw it: every update of the
 * upstream branch (a push, or a fetch that brought it) is in its reflog with a
 * time, and the commits between two updates arrived with the later one. Git keeps
 * no push time itself; a commit older than the reflog has none ('' then).
 */
let pushTimesCache: { head: string; times: Map<string, string> } = { head: '', times: new Map() }

async function pushTimes($: Engine): Promise<Map<string, string>> {
  const name = await git($, ['rev-parse', '--symbolic-full-name', '@{u}'])
  const ref = name.exitCode === 0 ? name.stdout.trim() : ''
  if (!ref) return new Map()
  const rl = await git($, ['reflog', 'show', '-n', '20', '--date=format:%d.%m %H:%M', '--format=%H%x1f%gd', ref])
  if (rl.exitCode !== 0) return new Map()
  // Newest first: [hash, time].
  const entries = rl.stdout
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => {
      const [hash = '', gd = ''] = l.split('\x1f')
      return [hash, /@\{(.*)\}$/.exec(gd)?.[1] ?? ''] as const
    })
    .filter(([h, t]) => h !== '' && t !== '')
  const head = entries.map(([h, t]) => `${h}${t}`).join(',')
  if (head === pushTimesCache.head) return pushTimesCache.times
  const times = new Map<string, string>()
  // Oldest first, so a commit keeps the time it first reached GitHub.
  for (let i = entries.length - 1; i >= 0; i--) {
    const [cur, at] = entries[i]!
    const prev = entries[i + 1]?.[0]
    // The oldest update in the reflog: only its own commit is dated, not what came before.
    const arrived = prev
      ? (await git($, ['rev-list', '-n', '200', `${prev}..${cur}`])).stdout.split('\n').map(s => s.trim()).filter(Boolean)
      : [cur]
    for (const h of arrived) if (!times.has(h)) times.set(h, at)
  }
  pushTimesCache = { head, times }
  return times
}

/**
 * Puts a commit's number on the clipboard: the surface's own copy, else Windows'
 * `clip` (a desktop surface may have no clipboard path of its own).
 */
async function copyHash($: Engine, hash: string, surface?: string) {
  let isCopied = false
  try {
    const r = await $.ui.copy({ text: hash, ...(surface ? { surface } : {}) } as any)
    isCopied = r.isCopied
  } catch {
    // Falls back below.
  }
  if (!isCopied && /^[A-Za-z]:/.test(repoRoot || sessionFolder)) {
    const r = await $.process.run(['clip'], { stdin: hash }).catch(() => null)
    isCopied = r?.exitCode === 0
  }
  $.ui.toast(isCopied ? `Скопировано: ${hash}` : `Не удалось скопировать. Номер коммита: ${hash}`)
}

/** The last 15 commits, or — while searching — up to 50 whose message matches `q`. */
async function loadHistory($: Engine, hasUpstream: boolean, q: string): Promise<GitCommit[]> {
  const unpushed = new Set<string>()
  if (hasUpstream) {
    const pending = await git($, ['rev-list', '--abbrev-commit', '@{u}..HEAD'])
    if (pending.exitCode === 0) {
      for (const h of pending.stdout.split('\n')) if (h.trim()) unpushed.add(h.trim())
    }
  }
  const log = await git($, [
    'log',
    ...(q ? ['-50', '-i', '--fixed-strings', `--grep=${q}`] : ['-15']),
    '--shortstat',
    '--format=%x1e%h%x1f%ad%x1f%s%x1f%D',
    '--date=format:%d.%m %H:%M',
  ])
  const logged = log.exitCode === 0 ? parseLog(log.stdout, unpushed, hasUpstream) : []
  const times = hasUpstream ? await pushTimes($) : new Map<string, string>()
  return logged.map(c => {
    if (!c.isPushed) return c
    for (const [full, at] of times) if (full.startsWith(c.hash)) return { ...c, pushedAt: at }
    return c
  })
}

// Each keystroke in the history search: only the last one, a moment after typing
// stops, reads git — and only the history, not the whole repository.
let searchSeq = 0
const SEARCH_PAUSE_MS = 300

async function searchHistory($: Engine, { now = false } = {}) {
  const mine = ++searchSeq
  if (!now) await $.clock.sleep(SEARCH_PAUSE_MS)
  if (mine !== searchSeq || !repoRoot) return
  const q = (await read($, query)).trim()
  const commits = await loadHistory($, (await read($, view)).hasUpstream, q)
  // A newer keystroke has its own answer coming: this one is stale.
  if (mine !== searchSeq || q !== (await read($, query)).trim()) return
  await update($, view, v => ({ ...v, commits }))
}

async function refresh($: Engine, { fetch = false } = {}) {
  try {
    await syncFolder($)
    const top = await $.process.run(['git', 'rev-parse', '--show-toplevel'], {
      ...(sessionFolder ? { cwd: sessionFolder } : {}),
    })
    if (top.exitCode !== 0) {
      repoRoot = ''
      await update($, view, () => ({ ...EMPTY_VIEW, hasRepo: false, folder: sessionFolder }))
      void checkGh($)
      return
    }
    repoRoot = top.stdout.trim()

    const remoteUrl = await git($, ['remote', 'get-url', 'origin'])
    const remote = remoteUrl.exitCode === 0 ? parseRemote(remoteUrl.stdout) : NO_REMOTE
    if (fetch && remote.url) await git($, ['fetch', '--quiet', 'origin'], { timeoutMs: 60_000 })

    const status = await git($, ['status', '--porcelain=v1', '-b', '-uall'])
    const { branch, ahead, behind, hasUpstream, files: listed } = parseStatus(status.stdout)
    const files = await newestFirst($, listed)

    const q = (await read($, query)).trim()
    const commits = await loadHistory($, hasUpstream, q)

    // What GitHub holds now, as git last saw it: the newest commit there.
    let lastPushed = NO_PUSHED
    if (hasUpstream) {
      const up = await git($, ['log', '-1', '--format=%h%x1f%ad%x1f%s', '--date=format:%d.%m %H:%M', '@{u}'])
      const [hash = '', date = '', ...subject] = up.exitCode === 0 ? up.stdout.trim().split('\x1f') : []
      if (hash) lastPushed = { hash, date, subject: subject.join('\x1f') }
    }

    // A search typed while this ran has its own answer: never put this older one over it.
    const qNow = (await read($, query)).trim()
    await update($, view, v => ({
      lastPushed,
      hasRepo: true,
      folder: repoRoot,
      branch,
      ahead,
      behind,
      hasUpstream,
      remote,
      files,
      commits: q === qNow ? commits : v.commits,
      error: '',
    }))

    if (!remote.url) void checkGh($)

    // Keep the "Было / Стало" window current while it shows a changed file.
    const open = await read($, sideDiff)
    if (open.source === 'work') {
      const still = files.find(f => f.path === open.path)
      if (still) {
        const out = await workingDiff($, still, commits.length > 0)
        await update($, sideDiff, d =>
          d.source === 'work' && d.path === still.path
            ? sideOf('work', still.path, '', still.code, parseDiff(out.stdout))
            : d,
        )
      } else {
        const done: DiffLine[] = [{ kind: 'note', text: 'Изменений в этом файле больше нет — всё сохранено.' }]
        await update($, sideDiff, d => (d.source === 'work' && d.path === open.path ? sideOf('work', d.path, '', d.code, done) : d))
      }
    }
  } catch (err) {
    await update($, view, v => ({ ...v, error: `Не удалось прочитать git: ${String(err)}` }))
  }
}

/** Is the GitHub CLI there and signed in? Fills setup.ghUser. */
async function checkGh($: Engine) {
  const s = await read($, setup)
  if (s.ghChecked) return
  const who = await gh($, ['api', 'user', '--jq', '.login'], 20_000)
  const login = who.exitCode === 0 ? who.stdout.trim() : ''
  await update($, setup, x => ({
    ...x,
    ghChecked: true,
    ghUser: login,
    repoName: x.repoName || folderName(repoRoot || sessionFolder),
  }))
}

// ---------- changes and commits, opened in place ----------

const LOADING: DiffLine[] = [{ kind: 'note', text: 'Загружаю…' }]

function baseName(path: string) {
  const slash = path.lastIndexOf('/')
  return slash >= 0 ? path.slice(slash + 1) : path
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

// ---------- explanations of the changes, written by a model on request ----------

/** Each run of changed rows, as the model reads it: `- old` and `+ new` lines. */
function changeBlocks(d: SideDiff): string[] {
  const blocks: string[] = []
  let cur: string[] = []
  for (const r of d.rows) {
    if (r.kind === 'change') {
      if (r.leftNo > 0) cur.push(`- ${r.left}`)
      if (r.rightNo > 0) cur.push(`+ ${r.right}`)
    } else if (cur.length > 0) {
      blocks.push(cur.join('\n'))
      cur = []
    }
  }
  if (cur.length > 0) blocks.push(cur.join('\n'))
  return blocks
}

/** For each row, the block whose last changed row it is (-1 for none): where a note goes. */
function blockEnds(d: SideDiff): number[] {
  let n = -1
  return d.rows.map((r, i) => {
    if (r.kind !== 'change') return -1
    const next = d.rows[i + 1]
    if (next && next.kind === 'change') return -1
    n += 1
    return n
  })
}

/** Names one diff: explanations are kept per file, version and content. */
function explainKey(d: SideDiff) {
  let h = 5381
  for (const b of changeBlocks(d)) for (let i = 0; i < b.length; i++) h = ((h * 33) ^ b.charCodeAt(i)) >>> 0
  return `${d.source}:${d.hash}:${d.path}:${h.toString(36)}`
}

// Notes already written this session, per diff and block, so asking again costs nothing.
const explained = new Map<string, string>()

// Most characters of one block's code sent to the model, so a huge block stays cheap.
const MAX_EXPLAIN_CHARS = 6_000

function explainPrompt(path: string, block: string) {
  const text = block.length > MAX_EXPLAIN_CHARS ? `${block.slice(0, MAX_EXPLAIN_CHARS)}\n…(обрезано)` : block
  return (
    `Файл: ${path}\n\n` +
    'Ниже изменённый блок кода: строки с «-» удалены, с «+» добавлены.\n' +
    'Напиши по-русски 1–2 коротких простых предложения: что изменилось и зачем это нужно, ' +
    'понятно человеку, который только учится программировать. Только сам ответ: без вступления, без markdown и без кода.\n\n' +
    text
  )
}

/** Explains one changed block of the diff open now; the note lands under that block. */
async function explainBlock($: Engine, key: string, n: number) {
  const d = await read($, sideDiff)
  if (!d.source || explainKey(d) !== key) return
  const block = changeBlocks(d)[n]
  if (block === undefined) return
  const fresh = (x: GitExplain): GitExplain => (x.key === key ? x : { ...NO_EXPLAIN, key })
  const known = explained.get(`${key}#${n}`)
  if (known) {
    await update($, explain, x => {
      const e = fresh(x)
      const notes = [...e.notes]
      notes[n] = known
      return { ...e, notes }
    })
    await rewriteWindow($, d)
    return
  }
  const now = fresh(await read($, explain))
  if (now.working.includes(n)) return
  await update($, explain, x => {
    const e = fresh(x)
    return { ...e, working: [...e.working.filter(i => i !== n), n], error: '' }
  })
  await rewriteWindow($, d)
  let note = ''
  let error = ''
  try {
    const r = await $.model.complete({ model: 'haiku', prompt: explainPrompt(d.path, block), maxTokens: 400, timeoutMs: 60_000 })
    note = r.isAnswered ? r.text.trim() : ''
    if (!note) error = 'Модель не ответила — попробуйте ещё раз.'
  } catch (err) {
    error = `Не удалось спросить модель: ${firstLine(String(err))}`
  }
  if (note) explained.set(`${key}#${n}`, note)
  await update($, explain, x => {
    const e = fresh(x)
    const notes = [...e.notes]
    if (note) notes[n] = note
    return { ...e, notes, working: e.working.filter(i => i !== n), error }
  })
  // The window shows this diff only if the person still looks at it.
  const still = await read($, sideDiff)
  if (explainKey(still) === key) await rewriteWindow($, still)
}

// ---------- the bridge: a press in the «Было / Стало» window reaches the plugin ----------

// The window is a page Edge opens from a file, so it cannot call the plugin itself.
// A small PowerShell listener on localhost takes its presses and prints them; the
// plugin reads that output. A random token in the page keeps any other page out.
const BRIDGE_PS1 = `
$ErrorActionPreference = 'Stop'
$token = $args[0]
$listener = $null
$port = 0
for ($i = 0; $i -lt 25; $i++) {
  $p = Get-Random -Minimum 49200 -Maximum 64900
  try {
    $l = New-Object System.Net.HttpListener
    $l.Prefixes.Add("http://localhost:$p/")
    $l.Start()
    $listener = $l; $port = $p; break
  } catch {}
}
if (-not $listener) { [Console]::Out.WriteLine('FAIL'); [Console]::Out.Flush(); exit 1 }
[Console]::Out.WriteLine("READY $port"); [Console]::Out.Flush()
while ($listener.IsListening) {
  $c = $listener.GetContext()
  $q = $c.Request.QueryString
  $r = $c.Response
  $r.Headers.Add('Access-Control-Allow-Origin', '*')
  if ($c.Request.Url.AbsolutePath -eq '/explain' -and $q['t'] -eq $token -and $q['b'] -match '^[0-9]+$') {
    [Console]::Out.WriteLine("EXPLAIN $($q['b']) $($q['k'])"); [Console]::Out.Flush()
    $r.StatusCode = 204
  } else { $r.StatusCode = 403 }
  $r.Close()
}
`

type Bridge = { port: number; token: string }
let bridge: Promise<Bridge | null> | null = null
let bridgeFailures = 0

function randomToken() {
  let s = ''
  for (let i = 0; i < 32; i++) s += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]
  return s
}

/** Starts the listener once per load of the plugin; null where it cannot run. */
function ensureBridge($: Engine): Promise<Bridge | null> {
  if (bridge) return bridge
  // A listener that keeps failing is not started again and again: the window then
  // simply has no button, and the side pane still explains.
  if (bridgeFailures >= 3) return Promise.resolve(null)
  bridge = (async () => {
    try {
      const env = await $.process.hookEnv()
      const folder = env.CLAUDE_PLUGIN_DATA
      if (!folder) return null
      const script = `${folder.replace(/\\/g, '/')}/explain-bridge.ps1`
      await $.fs.write(script, BRIDGE_PS1)
      const token = randomToken()
      const child = $.process.spawn({
        argv: ['powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, token],
      })
      return await new Promise<Bridge | null>(resolve => {
        let ready = false
        let rest = ''
        void (async () => {
          try {
            for await (const { stream, text } of child) {
              if (stream !== 'stdout') continue
              rest += text
              let i: number
              while ((i = rest.indexOf('\n')) >= 0) {
                const line = rest.slice(0, i).trim()
                rest = rest.slice(i + 1)
                const up = /^READY (\d+)$/.exec(line)
                if (up && !ready) {
                  ready = true
                  resolve({ port: Number(up[1]), token })
                  continue
                }
                if (line === 'FAIL' && !ready) {
                  ready = true
                  resolve(null)
                  continue
                }
                const ask = /^EXPLAIN (\d+) (.*)$/.exec(line)
                if (ask) void explainBlock($, ask[2] ?? '', Number(ask[1]))
              }
            }
          } catch {
            // The listener could not start or stopped: the window then offers no button.
          }
          if (!ready) {
            bridgeFailures += 1
            resolve(null)
          }
          bridge = null
        })()
      })
    } catch {
      bridgeFailures += 1
      bridge = null
      return null
    }
  })()
  return bridge
}

/** The window's page written again (it reloads itself while a note is being written). */
async function rewriteWindow($: Engine, d: SideDiff) {
  try {
    const env = await $.process.hookEnv()
    const folder = env.CLAUDE_PLUGIN_DATA
    if (!folder || !/^[A-Za-z]:/.test(repoRoot || sessionFolder)) return
    const v = await read($, view)
    const file = `${folder.replace(/\\/g, '/')}/diff-view.html`
    const b = await ensureBridge($)
    await $.fs.write(file, diffHtml(d, v.remote.slug || folderName(v.folder), await read($, explain), b))
  } catch {
    // The pane beside the chat shows the notes too.
  }
}

/** The "Было / Стало" page shown in its own window: two columns, dark, like an editor's diff. */
function diffHtml(d: SideDiff, repoLabel: string, ex: GitExplain = NO_EXPLAIN, b: Bridge | null = null) {
  const key = explainKey(d)
  const mine = ex.key === key
  const notes = mine ? ex.notes : []
  const working = mine ? ex.working : []
  const ends = blockEnds(d)
  const banner = mine && ex.error ? `<div class="explain-state err">${escapeHtml(ex.error)}</div>` : ''
  // Under each changed block: its note, «writing…», or the button that asks for one.
  // It hangs right under the block, under «Стало», on the block's own tint, so it reads
  // as part of that block; a gap below it parts it from the code that follows.
  const tail = (inner: string, cls = '') =>
    `<tr class="tail"><td colspan="2" class="tail-was"></td><td colspan="2" class="tail-now ${cls}">${inner}</td></tr>`
  const explainRow = (n: number) => {
    const text = notes[n]
    if (text) return tail(`<div class="note-box">💬 ${escapeHtml(text)}</div>`)
    if (working.includes(n)) return tail('<div class="note-box wait">💬 Пишу пояснение этого блока…</div>')
    if (!b) return ''
    return tail(
      `<button class="ask" data-b="${n}" title="Короткое пояснение этого блока простыми словами. Тратит лимит Claude.">💬 Объяснить этот блок ↑</button>`,
    )
  }
  const [label, bg, fg] = fileKind(d.path)
  const { name, dir } = splitPath(d.path)
  const cell = (no: number, text: string, cls: string) =>
    `<td class="no ${cls}">${no > 0 ? no : ''}</td><td class="code ${cls}">${
      cls === 'empty' ? '' : escapeHtml(text) || '&nbsp;'
    }</td>`
  const body = d.rows
    .map((r, i) => {
      if (r.kind === 'hunk') return `<tr class="hunk"><td colspan="4">строка ${r.rightNo || r.leftNo}</td></tr>`
      if (r.kind === 'note') return `<tr class="note"><td colspan="4">${escapeHtml(r.left)}</td></tr>`
      if (r.kind === 'same') return `<tr>${cell(r.leftNo, r.left, 'same')}${cell(r.rightNo, r.right, 'same')}</tr>`
      const row = `<tr>${cell(r.leftNo, r.left, r.leftNo > 0 ? 'del' : 'empty')}${cell(
        r.rightNo,
        r.right,
        r.rightNo > 0 ? 'add' : 'empty',
      )}</tr>`
      const n = ends[i] ?? -1
      return n >= 0 ? `${row}\n${explainRow(n)}` : row
    })
    .join('\n')
  const where = d.source === 'commit' ? `коммит ${escapeHtml(d.hash)}` : 'несохранённые изменения'
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<title>Было / Стало — ${escapeHtml(name)}</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #16181d; color: #d4d7dd; font: 14px/1.45 "Segoe UI", system-ui, sans-serif; }
  header { position: sticky; top: 0; z-index: 2; background: #1c1f26; border-bottom: 1px solid #2c313b; padding: 12px 18px 0; }
  .title { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .chip { color: ${bg}; font: 700 12px/1 ui-monospace, Consolas, monospace; }
  .name { font-size: 17px; font-weight: 600; color: #fff; }
  .dir { color: #8b93a1; font-size: 13px; }
  .meta { color: #8b93a1; font-size: 12px; margin: 4px 0 10px; }
  .plus { color: #3fb950; } .minus { color: #f85149; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; font-weight: 600; font-size: 13px; }
  .cols div { padding: 6px 10px; }
  .was { color: #f85149; border-top: 2px solid #f85149; } .now { color: #3fb950; border-top: 2px solid #3fb950; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font: 13px/1.5 "Cascadia Code", Consolas, ui-monospace, monospace; }
  td { vertical-align: top; }
  td.no { width: 52px; text-align: right; padding: 0 8px; color: #5d6470; user-select: none; }
  td.code { padding: 0 10px; white-space: pre-wrap; word-break: break-word; border-right: 1px solid #23272f; }
  td.same { color: #aab1bd; }
  td.del { background: rgba(248, 81, 73, .14); color: #ffb1ab; }
  td.no.del { background: rgba(248, 81, 73, .22); color: #f85149; }
  td.add { background: rgba(63, 185, 80, .14); color: #aff5b4; }
  td.no.add { background: rgba(63, 185, 80, .22); color: #3fb950; }
  td.empty { background: repeating-linear-gradient(135deg, #1a1d23 0 6px, #1d2027 6px 12px); }
  tr.hunk td { background: #1f2a3a; color: #79a7e3; font: 12px "Segoe UI", sans-serif; padding: 4px 12px; }
  tr.note td { color: #8b93a1; font-style: italic; padding: 10px 14px; }
  .hint { color: #5d6470; font-size: 12px; padding: 10px 18px 16px; }
  tr.tail td { border-bottom: 14px solid #16181d; }
  td.tail-was { background: rgba(248, 81, 73, .05); }
  td.tail-now { background: rgba(63, 185, 80, .09); padding: 6px 10px 8px 62px; }
  .note-box { color: #d5deec; font: 13px/1.5 "Segoe UI", system-ui, sans-serif; background: #1d2330; border-left: 3px solid #6f8fd8; border-radius: 0 6px 6px 0; padding: 7px 12px; }
  .note-box.wait { color: #9fb6e6; font-style: italic; }
  button.ask { font: 12px "Segoe UI", system-ui, sans-serif; color: #9fb6e6; background: #1d2330; border: 1px solid #34405a; border-radius: 6px; padding: 3px 10px; cursor: pointer; }
  button.ask:hover { background: #26304a; color: #d6e2ff; }
  button.ask:disabled { opacity: .7; cursor: default; }
  .explain-state { color: #9fb6e6; font-size: 13px; margin: 0 0 8px; }
  .explain-state.err { color: #f0a07a; }
</style></head>
<body>
<header>
  <div class="title"><span class="chip">${escapeHtml(label)}</span><span class="name">${escapeHtml(name)}</span><span class="dir">${escapeHtml(dir)}</span></div>
  <div class="meta">${escapeHtml(repoLabel)} · ${where} · <span class="plus">+${d.added}</span> <span class="minus">−${d.removed}</span></div>
  ${banner}
  <div class="cols"><div class="was">Было</div><div class="now">Стало</div></div>
</header>
<table><colgroup><col style="width:52px"><col><col style="width:52px"><col></colgroup>
${body}
</table>
<div class="hint">Esc — закрыть окно</div>
<script>addEventListener('keydown', e => { if (e.key === 'Escape') window.close() })</script>
<script>
  // The plugin writes this file again as a note is written: read it again until then,
  // keeping the place on the page.
  const y = Number(sessionStorage.getItem('y') || 0); if (y) scrollTo(0, y)
  const again = () => setTimeout(() => { sessionStorage.setItem('y', String(scrollY)); location.reload() }, 1500)
  const asked = Number(sessionStorage.getItem('asked') || 0)
  if (${working.length > 0}) again()
  else if (asked && Date.now() - asked < 8000) again()
  else { sessionStorage.removeItem('asked'); sessionStorage.removeItem('y') }
  ${
    b
      ? `const ask = 'http://localhost:${b.port}/explain?t=${b.token}&k=' + encodeURIComponent(${JSON.stringify(key).replace(/</g, '\\u003c')})
  for (const btn of document.querySelectorAll('button.ask')) btn.addEventListener('click', () => {
    btn.disabled = true; btn.textContent = '💬 Пишу пояснение…'
    fetch(ask + '&b=' + btn.dataset.b, { mode: 'no-cors' }).catch(() => {})
    sessionStorage.setItem('asked', String(Date.now())); again()
  })`
      : ''
  }
</script>
</body></html>`
}

/**
 * Shows the diff in a window of its own: Microsoft Edge in app mode (no tabs,
 * no address bar), about 60% of a Full HD screen, centred. False when it
 * could not, so the caller falls back to the pane.
 */
async function showInWindow($: Engine, d: SideDiff) {
  if (!/^[A-Za-z]:/.test(repoRoot || sessionFolder)) return false // Windows only
  try {
    const env = await $.process.hookEnv()
    const folder = env.CLAUDE_PLUGIN_DATA
    if (!folder) return false
    const v = await read($, view)
    const file = `${folder.replace(/\\/g, '/')}/diff-view.html`
    // The listener starts with the first window: it answers ready or failed at once.
    const b = await ensureBridge($)
    await $.fs.write(file, diffHtml(d, v.remote.slug || folderName(v.folder), await read($, explain), b))
    const url = `file:///${encodeURI(file).replace(/#/g, '%23')}`
    const started = await $.process.run(
      [
        'cmd',
        '/c',
        'start',
        '',
        'msedge',
        `--app=${url}`,
        '--window-size=1180,720',
        '--window-position=370,170',
      ],
      { timeoutMs: 15_000 },
    )
    return started.exitCode === 0
  } catch {
    return false
  }
}

/** Shows a computed diff: its own window when it can, else the pane beside the chat. */
async function present($: Engine, d: SideDiff, title: string) {
  await update($, sideDiff, () => d)
  // Notes written earlier for this very change come back without asking the model again.
  const key = explainKey(d)
  const notes = changeBlocks(d).map((_, n) => explained.get(`${key}#${n}`) ?? '')
  await update($, explain, (x): GitExplain => (x.key === key ? x : { ...NO_EXPLAIN, key, notes }))
  if (await showInWindow($, d)) return
  void $.ui.open({ id: DIFF_PANE, title, focus: true, closeOnEscape: true, columns: 160 })
}

/** Opens a changed file as «Было / Стало». */
async function openWorkDiff($: Engine, f: GitFile) {
  const v = await read($, view)
  const out = await workingDiff($, f, v.commits.length > 0)
  await present($, sideOf('work', f.path, '', f.code, parseDiff(out.stdout)), `Было / Стало — ${baseName(f.path)}`)
}

/** Opens a file of a commit as «Было / Стало»: before and after that commit. */
async function openCommitDiff($: Engine, hash: string, path: string) {
  const out = await git($, ['show', '--no-color', '-U3', '--format=', hash, '--', path])
  await present($, sideOf('commit', path, hash, 'M', parseDiff(out.stdout)), `Было / Стало — ${baseName(path)} (${hash})`)
}

async function toggleCommit($: Engine, hash: string) {
  const open = await read($, commitView)
  if (open.hash === hash) {
    await update($, commitView, () => NO_COMMIT)
    return
  }
  const body = await git($, ['show', '-s', '--format=%B', hash])
  const stat = await git($, ['show', '--no-color', '--numstat', '--format=', hash])
  const files: CommitFile[] = stat.stdout
    .split('\n')
    .filter(Boolean)
    .map((row: string) => {
      const [added = '', removed = '', ...rest] = row.split('\t')
      let path = rest.join('\t')
      // A rename reads `dir/{old => new}/file` or `old => new`: keep the new name.
      path = path.replace(/\{[^{}]* => ([^{}]*)\}/, '$1').replace(/^.* => /, '').replace(/\/\//g, '/')
      return { path, added: added === '-' ? '' : added, removed: removed === '-' ? '' : removed }
    })
  await update($, commitView, () => ({ hash, body: body.stdout.trim(), files, filePath: '', lines: [] }))
}

// ---------- committing and pushing ----------

async function writeMessage($: Engine, stat: string, diff: string) {
  const count = Math.max(1, stat.trim().split('\n').length - 1)
  const fallback = `chore: обновление (${count} файл(ов))`
  try {
    const r = await $.model.complete({
      model: 'haiku',
      effort: 'low',
      maxTokens: 400,
      system:
        'Ты пишешь сообщения git-коммитов на русском языке. Формат: первая строка — ' +
        'тип(область): кратко что сделано (до 72 символов, типы feat, fix, style, ' +
        'refactor, chore, docs, build). Затем пустая строка и 1–4 коротких пункта ' +
        '«- ...» о главном. Без кавычек, без markdown-заголовков, без пояснений — ' +
        'только текст сообщения.',
      prompt: `Изменённые файлы:\n${stat}\n\nИзменения (могут быть обрезаны):\n${diff}`,
    })
    if (r.isAnswered && r.text.trim()) return r.text.trim().replace(/^```\w*\n?|```$/g, '').trim()
  } catch {
    // fall back to a plain message
  }
  return fallback
}

/** Stages everything but .claude/, refuses secrets. Returns the staged paths, or null when refused. */
async function stageAll($: Engine, say: Say): Promise<string[] | null> {
  const added = await git($, ['add', '-A'])
  if (added.exitCode !== 0) {
    await say(`Не удалось подготовить файлы: ${firstLine(added.stderr)}`, true)
    return null
  }
  const names = await git($, ['diff', '--cached', '--name-only'])
  const staged = names.stdout.split('\n').map((s: string) => s.trim()).filter(Boolean)
  const secrets: string[] = []
  for (const p of staged) {
    if (ENV_TEMPLATE.test(p)) {
      const body = await git($, ['show', `:${p}`])
      if (body.exitCode === 0 && !REAL_KEY.test(body.stdout)) continue
      secrets.push(p)
    } else if (SECRET_FILE.test(p)) secrets.push(p)
  }
  if (secrets.length > 0) {
    await git($, ['reset', '-q'])
    await say(
      `Остановлено: похоже на файлы с ключами — ${secrets.join(', ')}. ` +
        'Их нельзя отправлять в git. Уберите их или добавьте в .gitignore.',
      true,
    )
    return null
  }
  return staged
}

/** The message for what is staged: the person's own text, else one written from the diff. */
async function composeMessage($: Engine, step: (t: string) => Promise<unknown>) {
  const typed = (await read($, draft)).trim()
  if (typed) return typed
  await step('Составляю описание изменений…')
  const stat = await git($, ['diff', '--cached', '--stat'])
  const diff = await git($, ['diff', '--cached', '--no-color', '-U2'])
  return writeMessage($, stat.stdout.slice(0, 4000), diff.stdout.slice(0, 14000))
}

/** Commits what is staged with `message` (else one written now). Returns the subject, or null. */
async function commitStaged($: Engine, say: Say, step: (t: string) => Promise<unknown>, given?: string) {
  const message = given?.trim() || (await composeMessage($, step))
  await step('Сохраняю коммит…')
  const commit = await git($, ['commit', '-q', '-F', '-'], { stdin: `${message}\n` })
  if (commit.exitCode !== 0) {
    await say(`Коммит не получился: ${firstLine(commit.stderr || commit.stdout)}`, true)
    return null
  }
  await update($, draft, () => '')
  return firstLine(message)
}

async function push($: Engine, say: Say, subject = '') {
  const v = await read($, view)
  const args = v.hasUpstream ? ['push', 'origin', 'HEAD'] : ['push', '-u', 'origin', 'HEAD']
  let pushed = await git($, args, { timeoutMs: 120_000 })
  if (pushed.exitCode !== 0 && /rejected|fetch first|non-fast-forward/i.test(pushed.stderr)) {
    // GitHub has commits this computer does not: take them first, then push.
    const pulled = await git($, ['pull', '--rebase', '--autostash', '--quiet', 'origin', v.branch || 'HEAD'], {
      timeoutMs: 120_000,
    })
    if (pulled.exitCode !== 0) {
      await git($, ['rebase', '--abort'])
      await say(
        'В GitHub есть изменения, которые конфликтуют с вашими. Коммит сохранён на компьютере, ' +
          'но не отправлен — попросите Claude разобраться.',
        true,
      )
      return
    }
    pushed = await git($, args, { timeoutMs: 120_000 })
  }
  if (pushed.exitCode !== 0) {
    await say(`Коммит сохранён, но не отправлен: ${firstLine(pushed.stderr)}. Попробуйте ещё раз.`, true)
    return
  }
  // No lasting note: the «Последнее в GitHub» line under the button now names this commit.
  $.ui.toast(subject ? `Отправлено в GitHub: ${subject}` : 'Отправлено в GitHub')
}

/** The work every button does: one at a time, with what it is doing on the button. */
async function runTask($: Engine, task: (say: Say, step: (t: string) => Promise<unknown>) => Promise<void>) {
  if (await read($, busy)) return
  await update($, note, () => NO_NOTE)
  const say: Say = (text, isError = false) => update($, note, () => ({ text, isError }))
  const step = (text: string) => update($, busy, () => text)
  try {
    await step('Работаю…')
    await task(say, step)
  } catch (err) {
    await say(`Ошибка: ${String(err)}`, true)
  } finally {
    await update($, busy, () => '')
    await refresh($)
  }
}

/**
 * "Отправить в гит", step one: stage everything and write the message, then
 * stop and show it for the person to read and edit. Nothing is committed yet.
 * With nothing new to commit but commits not yet on GitHub, it just pushes.
 */
function send($: Engine) {
  return runTask($, async (say, step) => {
    await refresh($)
    const v = await read($, view)
    await step('Готовлю файлы…')
    const staged = await stageAll($, say)
    if (staged === null) return

    if (staged.length === 0) {
      if (!(v.ahead > 0 || (!v.hasUpstream && v.commits.length > 0))) {
        await say('Отправлять нечего: всё уже в GitHub.')
        return
      }
      if (!v.remote.url) {
        await say('Коммиты есть только на компьютере. Чтобы они попали в GitHub, опубликуйте проект — кнопка ниже.')
        return
      }
      await step('Отправляю в GitHub…')
      await push($, say)
      return
    }

    const message = await composeMessage($, step)
    await update($, review, () => ({ isOpen: true, message, files: staged.length }))
  })
}

/** Step two: commit with the (possibly edited) message and push. */
function confirmSend($: Engine) {
  return runTask($, async (say, step) => {
    const r = await read($, review)
    if (!r.isOpen || !r.message.trim()) {
      await say('Описание пустое — напишите, что изменилось.', true)
      return
    }
    // Pick up anything that changed while the message was being read.
    const staged = await stageAll($, say)
    if (staged === null) return
    if (staged.length === 0) {
      await update($, review, () => NO_REVIEW)
      await say('Изменений больше нет — отправлять нечего.')
      return
    }
    const subject = await commitStaged($, say, step, r.message)
    if (subject === null) return
    await update($, review, () => NO_REVIEW)
    const v = await read($, view)
    if (!v.remote.url) {
      await say('Коммит сохранён на компьютере. Чтобы он попал в GitHub, опубликуйте проект — кнопка ниже.')
      return
    }
    await step('Отправляю в GitHub…')
    await push($, say, subject)
  })
}

/** Back out of the review: nothing is committed, the files are unstaged again. */
function cancelSend($: Engine) {
  return runTask($, async (say) => {
    await git($, ['reset', '-q'])
    await update($, review, () => NO_REVIEW)
    await say('Отправка отменена — изменения на месте.')
  })
}

// ---------- undoing changes: a file, or back to a commit ----------

/** Asks for a second press before an action that overwrites files. */
async function ask($: Engine, kind: GitConfirm['kind'], path = '', hash = '') {
  await update($, confirm, c =>
    c.kind === kind && c.path === path && c.hash === hash ? NO_CONFIRM : { kind, path, hash },
  )
}

/** Undo a changed file back to its last committed state (a new file is deleted). */
function discardFile($: Engine, f: GitFile) {
  return runTask($, async (say) => {
    await update($, confirm, () => NO_CONFIRM)
    let res
    if (f.code === '?' || f.code === 'A') {
      await git($, ['rm', '-q', '--cached', '--ignore-unmatch', '--', f.path])
      res = await git($, ['clean', '-f', '-q', '--', f.path])
    } else {
      res = await git($, ['restore', '--source=HEAD', '--staged', '--worktree', '--', f.path])
    }
    if (res.exitCode !== 0) {
      await say(`Не удалось вернуть ${f.path}: ${firstLine(res.stderr)}`, true)
      return
    }
    await say(f.code === '?' || f.code === 'A' ? `Удалён новый файл ${f.path}.` : `${f.path} — возвращён как было.`)
  })
}

/**
 * A file back to how it was in a commit. It lands as a change in «Изменения»:
 * nothing reaches GitHub until the person sends it.
 */
function restoreFileTo($: Engine, hash: string, path: string) {
  return runTask($, async (say) => {
    await update($, confirm, () => NO_CONFIRM)
    const res = await git($, ['restore', `--source=${hash}`, '--staged', '--worktree', '--', path])
    if (res.exitCode !== 0) {
      await say(`Не удалось вернуть файл: ${firstLine(res.stderr)}`, true)
      return
    }
    await git($, ['reset', '-q', '--', path])
    await say(`${path} — возвращён к версии ${hash}. Проверьте в «Изменениях» и отправьте, если всё так.`)
  })
}

/**
 * The whole project back to how it was in a commit, as new changes on top:
 * history is kept, and nothing reaches GitHub until the person sends it.
 * Refused while there are unsent changes, which it would overwrite.
 */
function rollbackTo($: Engine, hash: string) {
  return runTask($, async (say) => {
    await update($, confirm, () => NO_CONFIRM)
    const v = await read($, view)
    if (v.files.length > 0) {
      await say('Сначала отправьте или верните текущие изменения — откат перезаписал бы их.', true)
      return
    }
    const res = await git($, ['restore', `--source=${hash}`, '--staged', '--worktree', '--', '.'])
    if (res.exitCode !== 0) {
      await say(`Не удалось откатить: ${firstLine(res.stderr)}`, true)
      return
    }
    await git($, ['reset', '-q'])
    await update($, draft, () => `revert: откат проекта к версии ${hash}`)
    await say(
      `Проект возвращён к версии ${hash}. Разница — в «Изменениях»: проверьте и нажмите «Отправить в гит». ` +
        'Передумали — «Вернуть как было» у файлов.',
    )
  })
}

function pull($: Engine) {
  return runTask($, async (say, step) => {
    await step('Получаю изменения из GitHub…')
    const v = await read($, view)
    const pulled = await git($, ['pull', '--rebase', '--autostash', '--quiet', 'origin', v.branch || 'HEAD'], {
      timeoutMs: 120_000,
    })
    if (pulled.exitCode !== 0) {
      await git($, ['rebase', '--abort'])
      await say(`Не удалось получить изменения: ${firstLine(pulled.stderr)}. Попросите Claude разобраться.`, true)
      return
    }
    await say('Изменения из GitHub получены.')
  })
}

// ---------- versions (git tags) ----------

/** The version after the newest one, e.g. v1.2.3 → v1.2.4; v1.0.0 when there is none. */
async function nextVersion($: Engine) {
  const list = await git($, ['tag', '--list', 'v*', '--sort=-v:refname'])
  const last = list.stdout
    .split('\n')
    .map((t: string) => t.trim())
    .find((t: string) => /^v\d+(\.\d+){0,2}$/.test(t))
  if (!last) return 'v1.0.0'
  const parts = last.slice(1).split('.').map(Number)
  while (parts.length < 3) parts.push(0)
  parts[2] = (parts[2] ?? 0) + 1
  return `v${parts.join('.')}`
}

/** Opens (or closes) the version field under a commit, with the next number filled in. */
async function startTag($: Engine, hash: string) {
  const open = await read($, tagDraft)
  if (open.hash === hash) {
    await update($, tagDraft, () => NO_TAG)
    return
  }
  const name = await nextVersion($)
  await update($, tagDraft, () => ({ hash, name }))
}

/** Puts the version on the commit and sends it to GitHub. */
function createTag($: Engine) {
  return runTask($, async (say, step) => {
    const d = await read($, tagDraft)
    const name = d.name.trim()
    if (!d.hash) return
    if (!/^[A-Za-z0-9][A-Za-z0-9._\-\/]*$/.test(name)) {
      await say('Название версии — латинские буквы, цифры, точка, дефис, например v1.2.0.', true)
      return
    }
    await step('Ставлю версию…')
    const made = await git($, ['tag', '-a', name, '-m', name, d.hash])
    if (made.exitCode !== 0) {
      await say(
        /already exists/i.test(made.stderr)
          ? `Версия ${name} уже есть — выберите другое название.`
          : `Не удалось поставить версию: ${firstLine(made.stderr)}`,
        true,
      )
      return
    }
    await update($, tagDraft, () => NO_TAG)
    const v = await read($, view)
    if (!v.remote.url) {
      await say(`Версия ${name} поставлена на компьютере. В GitHub она уйдёт, когда проект будет опубликован.`)
      return
    }
    await step('Отправляю версию в GitHub…')
    const pushed = await git($, ['push', 'origin', `refs/tags/${name}`], { timeoutMs: 120_000 })
    if (pushed.exitCode !== 0) {
      await say(`Версия ${name} поставлена, но не отправлена: ${firstLine(pushed.stderr)}`, true)
      return
    }
    await say(`Версия ${name} поставлена и отправлена в GitHub.`)
    $.ui.toast(`Версия ${name}`)
  })
}

// ---------- a folder with no repository, or no GitHub yet ----------

function createRepo($: Engine) {
  return runTask($, async (say, step) => {
    const folder = await syncFolder($)
    if (!folder || isTooBroad(folder)) {
      await say('Эта папка слишком общая для репозитория (диск или домашняя папка). Откройте папку проекта.', true)
      return
    }
    await step('Создаю репозиторий…')
    const init = await $.process.run(['git', 'init', '-b', 'master'], { cwd: folder })
    if (init.exitCode !== 0) {
      await say(`Не удалось создать репозиторий: ${firstLine(init.stderr)}`, true)
      return
    }
    repoRoot = folder
    if (!(await $.fs.exists(`${folder}/.gitignore`))) {
      await $.fs.write(`${folder}/.gitignore`, DEFAULT_GITIGNORE)
    }
    await step('Готовлю файлы…')
    const staged = await stageAll($, say)
    if (staged === null) return
    if (staged.length === 0) {
      await say('Репозиторий создан. Файлов пока нет — первый коммит появится, когда они будут.')
      return
    }
    await step('Сохраняю первый коммит…')
    const commit = await git($, ['commit', '-q', '-F', '-'], { stdin: 'chore: первый коммит\n' })
    if (commit.exitCode !== 0) {
      await say(`Репозиторий создан, но коммит не получился: ${firstLine(commit.stderr || commit.stdout)}`, true)
      return
    }
    await say('Репозиторий создан, первый коммит сохранён. Теперь его можно опубликовать на GitHub.')
  })
}

function publish($: Engine) {
  return runTask($, async (say, step) => {
    const s = await read($, setup)
    const name = s.repoName.trim().replace(/\s+/g, '-')
    if (!name || !/^[A-Za-z0-9._-]+$/.test(name)) {
      await say('Название репозитория — латинские буквы, цифры, точка, дефис или подчёркивание.', true)
      return
    }
    if (!s.ghUser) {
      await say('GitHub CLI не подключён. Попросите Claude помочь войти в GitHub (gh auth login).', true)
      return
    }
    // Commit whatever is there first, so the published repository is not empty.
    const staged = await stageAll($, say)
    if (staged === null) return
    if (staged.length > 0) {
      const made = await commitStaged($, say, step)
      if (made === null) return
    }
    await step('Публикую на GitHub…')
    const made = await gh(
      $,
      ['repo', 'create', name, s.isPrivate ? '--private' : '--public', '--source', '.', '--remote', 'origin', '--push'],
      180_000,
    )
    if (made.exitCode !== 0) {
      await say(`Не удалось опубликовать: ${firstLine(made.stderr || made.stdout)}`, true)
      return
    }
    await say(`Опубликовано: github.com/${s.ghUser}/${name} (${s.isPrivate ? 'приватный' : 'публичный'})`)
    $.ui.toast('Проект опубликован на GitHub')
  })
}

async function openConnect($: Engine) {
  await update($, setup, s => ({ ...s, mode: 'connect' as const }))
  await checkGh($)
  const s = await read($, setup)
  if (s.ghUser && s.repos.length === 0) {
    const list = await gh($, ['repo', 'list', '--limit', '100', '--json', 'nameWithOwner,url,isPrivate'])
    if (list.exitCode === 0) {
      try {
        const rows = JSON.parse(list.stdout) as { nameWithOwner: string; url: string; isPrivate: boolean }[]
        const repos: GhRepo[] = rows.map(r => ({ slug: r.nameWithOwner, url: r.url, isPrivate: r.isPrivate }))
        await update($, setup, x => ({ ...x, repos }))
      } catch {
        // leave the list empty; the link field still works
      }
    }
  }
}

/** Connects the folder to an existing repository; files already here are kept as changes. */
function connect($: Engine, url: string) {
  return runTask($, async (say, step) => {
    const u = url.trim()
    if (!/^(https:\/\/|git@)/.test(u)) {
      await say('Вставьте ссылку вида https://github.com/имя/репозиторий', true)
      return
    }
    const folder = await syncFolder($)
    if (!folder || isTooBroad(folder)) {
      await say('Эта папка слишком общая для репозитория (диск или домашняя папка). Откройте папку проекта.', true)
      return
    }
    await step('Подключаю репозиторий…')
    const init = await $.process.run(['git', 'init', '-b', 'master'], { cwd: folder })
    if (init.exitCode !== 0) {
      await say(`Не удалось подготовить папку: ${firstLine(init.stderr)}`, true)
      return
    }
    repoRoot = folder
    const hasOrigin = (await git($, ['remote', 'get-url', 'origin'])).exitCode === 0
    await git($, hasOrigin ? ['remote', 'set-url', 'origin', u] : ['remote', 'add', 'origin', u])

    await step('Скачиваю историю из GitHub…')
    const fetched = await git($, ['fetch', 'origin'], { timeoutMs: 300_000 })
    if (fetched.exitCode !== 0) {
      await say(`Не удалось скачать: ${firstLine(fetched.stderr)}. Проверьте ссылку и доступ к репозиторию.`, true)
      return
    }
    const head = await git($, ['ls-remote', '--symref', 'origin', 'HEAD'])
    const branch = /ref: refs\/heads\/(\S+)\s+HEAD/.exec(head.stdout)?.[1] ?? ''
    if (!branch) {
      await say('Репозиторий в GitHub пустой. Подключено — нажмите «Отправить в гит», чтобы залить туда файлы.')
      return
    }
    // Point this folder at the remote branch without touching any file here:
    // whatever differs locally shows up as changes, nothing is lost.
    await git($, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`])
    const reset = await git($, ['reset', '-q', '--mixed', `origin/${branch}`])
    if (reset.exitCode !== 0) {
      await say(`Не удалось подключить: ${firstLine(reset.stderr)}`, true)
      return
    }
    await git($, ['branch', '--set-upstream-to', `origin/${branch}`])
    await update($, setup, s => ({ ...s, mode: '' as const }))
    const st = parseStatus((await git($, ['status', '--porcelain=v1', '-b', '-uall'])).stdout)
    await say(
      st.files.length > 0
        ? `Подключено к ${parseRemote(u).slug}. Файлы этой папки, которые отличаются от GitHub, показаны в «Изменениях».`
        : `Подключено к ${parseRemote(u).slug}. Папка совпадает с GitHub.`,
    )
  })
}

// ---------- drawing ----------

function codeColor(code: string) {
  if (code === 'D') return 'diffRemoved'
  if (code === '?' || code === 'A') return 'diffAdded'
  return 'warning'
}

/** One side of a row: its line number and text, coloured by what happened to it. */
function sideCell(Box: any, Text: any, no: number, text: string, tone: 'del' | 'add' | 'same' | 'empty') {
  const color = tone === 'del' ? 'diffRemoved' : tone === 'add' ? 'diffAdded' : undefined
  const bg = tone === 'del' ? 'diffRemovedDimmed' : tone === 'add' ? 'diffAddedDimmed' : undefined
  return (
    <Box flexDirection="row" width="50%" flexGrow={1} flexShrink={1} minWidth={0} backgroundColor={bg} paddingX="xs">
      <Text mono size="footnote" dimColor>
        {no > 0 ? String(no).padStart(4, ' ') : '    '}{' '}
      </Text>
      <Box flexGrow={1} flexShrink={1} minWidth={0}>
        <Text mono size="footnote" wrap="wrap" color={color} dimColor={tone === 'same'}>
          {tone === 'empty' ? ' ' : text === '' ? ' ' : text}
        </Text>
      </Box>
    </Box>
  )
}

// A coloured badge per kind of file, as an editor's file icons: label, background, text.
const FILE_KINDS: Array<[RegExp, string, string, string]> = [
  [/\.tsx$/i, 'TSX', '#3178c6', '#ffffff'],
  [/\.(ts|mts|cts)$/i, 'TS', '#3178c6', '#ffffff'],
  [/\.jsx$/i, 'JSX', '#f7df1e', '#1e1e1e'],
  [/\.(js|mjs|cjs)$/i, 'JS', '#f7df1e', '#1e1e1e'],
  [/\.json$/i, 'JSON', '#cbcb41', '#1e1e1e'],
  [/\.(css|scss|sass|less)$/i, 'CSS', '#663399', '#ffffff'],
  [/\.html?$/i, 'HTML', '#e34c26', '#ffffff'],
  [/\.(md|mdx)$/i, 'MD', '#519aba', '#ffffff'],
  [/\.py$/i, 'PY', '#3572a5', '#ffffff'],
  [/\.(ya?ml|toml)$/i, 'CFG', '#cb171e', '#ffffff'],
  [/\.(png|jpe?g|gif|svg|webp|ico|bmp)$/i, 'IMG', '#a074c4', '#ffffff'],
  [/(^|\/)\.env(\.|$)/i, 'ENV', '#e5c07b', '#1e1e1e'],
  [/(^|\/)\.git(ignore|attributes)$/i, 'GIT', '#f14e32', '#ffffff'],
  [/\.(lock)$|lock\.json$/i, 'LOCK', '#6b7280', '#ffffff'],
  [/\.(sh|ps1|bat|cmd)$/i, 'SH', '#4eaa25', '#ffffff'],
  [/\.(java|kt|kts|gradle)$/i, 'KT', '#a97bff', '#ffffff'],
  [/\.(rules)$/i, 'RULE', '#ffa000', '#1e1e1e'],
]

function fileKind(path: string): [string, string, string] {
  for (const [re, label, bg, fg] of FILE_KINDS) if (re.test(path)) return [label, bg, fg]
  const ext = /\.([A-Za-z0-9]{1,4})$/.exec(path)?.[1]
  return [ext ? ext.toUpperCase() : 'FILE', '#4b5563', '#ffffff']
}

/** The badge itself: e.g. a blue « TS ». */
function fileChip(Text: any, path: string) {
  // The kind's colour on the letters themselves, no filled square behind them.
  const [label, color] = fileKind(path)
  return (
    <Text color={color} weight="bold" size="caption" mono>
      {label}
    </Text>
  )
}

/**
 * One line of the history graph: the rail glyph (● a commit, │ the line on),
 * an optional inner glyph for an opened commit's branch (┌ │ ├ └), then content.
 */
function railRow(
  Box: any,
  Text: any,
  key: string,
  glyph: string,
  glyphColor: string | undefined,
  content: any,
  inner?: string,
  hoverScope?: string,
) {
  return (
    <Box key={key} flexDirection="row" alignItems="center">
      <Box width={2} flexShrink={0}>
        <Text mono color={glyphColor ?? 'subtle'}>
          {glyph}
        </Text>
      </Box>
      {/* An opened commit's content is only indented: the outer rail is the one line. */}
      {inner !== undefined && <Box width={2} flexShrink={0} />}
      <Box
        flexGrow={1}
        flexShrink={1}
        minWidth={0}
        {...(hoverScope ? { hover: { scope: hoverScope, backgroundColor: '#2b3140' } } : {})}
      >
        {content}
      </Box>
    </Box>
  )
}

// The status at a file's right edge, said in words rather than git's letters.
const STATUS_LETTER: Record<string, string> = {
  M: 'изменён',
  A: 'новый',
  D: 'удалён',
  R: 'переименован',
  C: 'скопирован',
  U: 'конфликт',
  '?': 'новый',
}

/**
 * One file on one line, as an editor's source control lists it: the type badge,
 * the name (pressed to open «Было / Стало»), its folder small and dim, and what
 * `right` holds at the far edge (a status letter, or lines added and removed).
 */
function fileLine(
  Box: any,
  Text: any,
  Button: any,
  key: string,
  path: string,
  name: string,
  dir: string,
  isOpen: boolean,
  onPress: () => unknown,
  right: any,
) {
  // Three columns, the same on every row: a badge of fixed width (so names line up
  // whatever the kind: TS, JSON, HTML), the name with its folder right under it
  // (cut, never wrapped), and the status pinned to the right edge.
  return (
    <Box flexDirection="row" alignItems="flex-start" gap="xs" width="100%" flexGrow={1}>
      <Box width={4} flexShrink={0}>
        {fileChip(Text, path)}
      </Box>
      <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
        <Button key={key} plain onPress={onPress}>
          <Text size="footnote" wrap="truncate-end">
            {isOpen ? `${name} ●` : name}
          </Text>
        </Button>
        {dir !== '' && (
          <Text dimColor size="caption" wrap="truncate-start">
            {dir.replace(/\/$/, '')}
          </Text>
        )}
      </Box>
      <Box flexShrink={0} justifyContent="flex-end">
        {right}
      </Box>
    </Box>
  )
}

/** A question under the row it belongs to, with a confirm and a cancel button. */
function confirmRow(
  Box: any,
  Text: any,
  Button: any,
  key: string,
  question: string,
  yes: string,
  onYes: () => unknown,
  onNo: () => unknown,
) {
  return (
    <Box flexDirection="column" gap="xs" borderStyle="round" borderColor="warning" paddingX="sm" paddingY="xs">
      <Text size="caption" wrap="wrap">
        {question}
      </Text>
      <Box flexDirection="row" flexWrap="wrap" gap="sm">
        <Button key={`${key}:yes`} variant="primary" onPress={onYes}>
          {yes}
        </Button>
        <Button key={`${key}:no`} dimColor onPress={onNo}>
          Отмена
        </Button>
      </Box>
    </Box>
  )
}

/** Escapes what markdown would read as markup, so a commit title shows as written. */
function escapeMd(text: string) {
  return text.replace(/([\\`*_[\]()<>#|~!])/g, '\\$1')
}

/** The link a commit title is drawn as: its page on GitHub, or a stand-in the press catches. */
function commitHref(webUrl: string, hash: string) {
  return webUrl ? `${webUrl}/commit/${hash}` : `https://commit.invalid/${hash}`
}

/** Breaks text into lines of at most `width` characters, at spaces where it can. */
function wrapWords(text: string, width: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let w = word
    while (w.length > width) {
      if (line) {
        lines.push(line)
        line = ''
      }
      lines.push(w.slice(0, width))
      w = w.slice(width)
    }
    if (!line) line = w
    else if (line.length + 1 + w.length <= width) line += ` ${w}`
    else {
      lines.push(line)
      line = w
    }
  }
  if (line) lines.push(line)
  return lines.length > 0 ? lines : ['']
}

function splitPath(path: string) {
  const slash = path.lastIndexOf('/')
  return { name: slash >= 0 ? path.slice(slash + 1) : path, dir: slash >= 0 ? path.slice(0, slash + 1) : '' }
}

/** The "Было / Стало" window: the file before on the left, after on the right. */
function renderSide($: Engine, Box: any, Text: any, Button: any, d: SideDiff, ex: GitExplain = NO_EXPLAIN) {
  const key = explainKey(d)
  const mine = ex.key === key
  const notes = mine ? ex.notes : []
  const working = mine ? ex.working : []
  const ends = blockEnds(d)
  if (!d.source) {
    return <Text dimColor>Нажмите на файл в панели Git, и здесь появится «Было / Стало».</Text>
  }
  const { name, dir } = splitPath(d.path)
  return (
    <Box flexDirection="column" gap="xs">
      <Text wrap="wrap">
        {fileChip(Text, d.path)} <Text weight="semibold">{name}</Text>
        {dir !== '' && <Text dimColor size="caption">{`  ${dir}`}</Text>}
      </Text>
      <Text size="caption" dimColor>
        {d.source === 'commit' ? `коммит ${d.hash} · ` : 'несохранённые изменения · '}
        <Text color="diffAdded">+{d.added}</Text> <Text color="diffRemoved">−{d.removed}</Text>
      </Text>
      <Box flexDirection="row">
        <Box width="50%" flexGrow={1} paddingX="xs">
          <Text weight="semibold" color="diffRemoved">
            Было
          </Text>
        </Box>
        <Box width="50%" flexGrow={1} paddingX="xs">
          <Text weight="semibold" color="diffAdded">
            Стало
          </Text>
        </Box>
      </Box>
      {mine && ex.error !== '' && <Text color="warning">{ex.error}</Text>}
      {d.rows.map((r, i) => {
        if (r.kind === 'hunk') {
          return (
            <Text dimColor size="caption">
              ─── строка {r.rightNo || r.leftNo} ───
            </Text>
          )
        }
        if (r.kind === 'note') {
          return (
            <Text dimColor italic wrap="wrap">
              {r.left}
            </Text>
          )
        }
        const isSame = r.kind === 'same'
        const n = ends[i] ?? -1
        const text = n >= 0 ? notes[n] : ''
        return (
          <Box flexDirection="column">
            <Box flexDirection="row" gap="xs">
              {sideCell(Box, Text, r.leftNo, r.left, isSame ? 'same' : r.leftNo > 0 ? 'del' : 'empty')}
              {sideCell(Box, Text, r.rightNo, r.right, isSame ? 'same' : r.rightNo > 0 ? 'add' : 'empty')}
            </Box>
            {text ? (
              <Box paddingX="sm" paddingY="xs" borderStyle="single" borderColor="suggestion">
                <Text wrap="wrap">💬 {text}</Text>
              </Box>
            ) : n >= 0 && working.includes(n) ? (
              <Text color="suggestion" size="caption">
                💬 Пишу пояснение…
              </Text>
            ) : n >= 0 ? (
              <Box flexDirection="row">
                <Button key={`explain-b:${n}`} plain dimColor onPress={() => explainBlock($, key, n)}>
                  💬 Объяснить
                </Button>
              </Box>
            ) : null}
          </Box>
        )
      })}
    </Box>
  )
}

/**
 * Text the app draws may hold no control character but a newline: one tab in a
 * commit message or a carriage return from git's output and the whole pane is
 * refused, leaving it blank. Tabs become spaces; the rest are dropped.
 */
function clean<T>(x: T): T {
  if (typeof x === 'string') return x.replace(/\t/g, '  ').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '') as T
  if (Array.isArray(x)) return x.map(clean) as T
  if (x && typeof x === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(x)) out[k] = clean(v)
    return out as T
  }
  return x
}

/** Puts the panel's own state back to how a fresh start has it, then reads git again. */
async function resetPane($: Engine) {
  await update($, note, () => NO_NOTE)
  await update($, sideDiff, () => NO_SIDE)
  await update($, commitView, () => NO_COMMIT)
  await update($, review, () => NO_REVIEW)
  await update($, confirm, () => NO_CONFIRM)
  await update($, tagDraft, () => NO_TAG)
  await update($, setup, () => NO_SETUP)
  await update($, explain, () => NO_EXPLAIN)
  await update($, showAllFiles, () => false)
  await update($, query, () => '')
  await update($, busy, () => '')
  await update($, view, () => EMPTY_VIEW)
  await refresh($)
}

/** How much of the lists one drawing holds: the app refuses a pane past 100,000 characters. */
type PaneCap = { commits: number; files: number }
const NO_CAP: PaneCap = { commits: Infinity, files: Infinity }
/** The app's limit is 100,000 characters; keep clear of it. */
const PANE_BUDGET = 90_000

async function drawPane(
  $: Engine,
  e: ResolveInput<'Pane'> & { viewport?: { rows?: number }; props?: unknown },
  cap: PaneCap = NO_CAP,
) {
  const { Box, Text, Button, Input, Select, Link } = $.ui.resolve(e)
  const v = clean(await read($, view))
  const working = clean(await read($, busy))
  const n = clean(await read($, note))
  const sd = clean(await read($, sideDiff))
  const rv = clean(await read($, review))
  const cfm = clean(await read($, confirm))
  const q = clean(await read($, query))
  const td = clean(await read($, tagDraft))
  const cv = clean(await read($, commitView))
  const s = clean(await read($, setup))
  const showAll = clean(await read($, showAllFiles))
  const rows = e.viewport?.rows ?? 30
  const fileRoom = Math.max(3, Math.min(14, Math.floor(rows / 3)))
  // Characters a commit title line holds: the pane's width less the card's frame and the arrow.
  const titleWidth = Math.max(18, ((e.props as any)?.bodyColumns ?? 40) - 6)

  const noteRow = n.text !== '' && (
    <Text color={n.isError ? 'error' : 'success'} wrap="wrap">
      {n.text}
    </Text>
  )
  const busyRow = working !== '' && <Text color="warning">{working}</Text>

  const publishBlock = (
    <Box flexDirection="column" gap="xs" borderStyle="round" borderDimColor paddingX="sm" paddingY="xs">
      <Text weight="semibold">Опубликовать на GitHub</Text>
      {!s.ghChecked && <Text dimColor>Проверяю, подключён ли GitHub…</Text>}
      {s.ghChecked && !s.ghUser && (
        <Text color="warning" wrap="wrap">
          GitHub CLI не подключён на этом компьютере. Попросите Claude: «помоги войти в GitHub».
        </Text>
      )}
      {s.ghUser !== '' && (
        <Box flexDirection="column" gap="xs">
          <Text dimColor size="caption">Аккаунт: {s.ghUser}</Text>
          <Input
            key="repo-name"
            label="Название репозитория"
            value={s.repoName}
            placeholder="my-project"
            onInput={value => update($, setup, x => ({ ...x, repoName: value }))}
            onSubmit={() => publish($)}
          />
          <Select
            key="visibility"
            label="Кто видит"
            value={s.isPrivate ? 'private' : 'public'}
            options={[
              { value: 'private', label: 'Приватный — только вы (рекомендую)' },
              { value: 'public', label: 'Публичный — виден всем' },
            ]}
            onSelect={value => update($, setup, x => ({ ...x, isPrivate: value !== 'public' }))}
          />
          <Button key="publish" variant="primary" onPress={() => publish($)}>
            Опубликовать
          </Button>
        </Box>
      )}
    </Box>
  )

  // ----- no repository yet -----
  if (!v.hasRepo) {
    const broad = isTooBroad(v.folder)
    return (
      <Box flexDirection="column" gap="sm">
        <Text weight="semibold">Эта папка ещё не в git</Text>
        <Text dimColor wrap="wrap">
          {v.folder}
        </Text>
        {broad ? (
          <Text color="warning" wrap="wrap">
            Это диск или домашняя папка — репозиторий здесь создавать не стоит. Откройте сессию в папке проекта.
          </Text>
        ) : s.mode === 'connect' ? (
          <Box flexDirection="column" gap="sm">
            <Text weight="semibold">Подключить существующий репозиторий</Text>
            <Text dimColor size="caption" wrap="wrap">
              История скачается из GitHub. Файлы этой папки не удаляются: то, что отличается, появится в «Изменениях».
            </Text>
            {s.repos.length > 0 && (
              <Select
                key="pick-repo"
                label="Ваши репозитории"
                options={s.repos.map(r => ({
                  value: r.url,
                  label: `${r.slug}${r.isPrivate ? ' 🔒' : ''}`,
                }))}
                value={s.url || undefined}
                onSelect={value => update($, setup, x => ({ ...x, url: value }))}
              />
            )}
            {s.ghChecked && !s.ghUser && (
              <Text dimColor size="caption" wrap="wrap">
                GitHub CLI не подключён — список ваших репозиториев недоступен, но можно вставить ссылку.
              </Text>
            )}
            <Input
              key="repo-url"
              label="Ссылка на репозиторий"
              value={s.url}
              placeholder="https://github.com/имя/репозиторий"
              onInput={value => update($, setup, x => ({ ...x, url: value }))}
              onSubmit={value => connect($, value)}
            />
            <Box flexDirection="row" flexWrap="wrap" gap="sm">
              <Button key="connect" variant="primary" onPress={async () => connect($, (await read($, setup)).url)}>
                Подключить
              </Button>
              <Button key="connect-cancel" dimColor onPress={() => update($, setup, x => ({ ...x, mode: '' as const }))}>
                Назад
              </Button>
            </Box>
          </Box>
        ) : (
          <Box flexDirection="column" gap="sm">
            <Button key="create" variant="primary" onPress={() => createRepo($)}>
              Создать репозиторий
            </Button>
            <Text dimColor size="caption" wrap="wrap">
              Новый git в этой папке, .gitignore (без node_modules, ключей и .env) и первый коммит.
            </Text>
            <Button key="open-connect" onPress={() => openConnect($)}>
              Подключить существующий
            </Button>
            <Text dimColor size="caption" wrap="wrap">
              Если проект уже есть на GitHub — выберите его из списка или вставьте ссылку.
            </Text>
          </Box>
        )}
        {busyRow}
        {noteRow}
      </Box>
    )
  }

  // ----- a repository -----
  const repoLabel = v.remote.slug || folderName(v.folder)
  return (
    <Box flexDirection="column" gap="sm">
      <Box flexDirection="column" gap="xs">
        <Box flexDirection="column">
          {v.remote.webUrl ? (
            <Link href={v.remote.webUrl} label={repoLabel} />
          ) : (
            <Text weight="semibold">{repoLabel}</Text>
          )}
          <Text dimColor size="caption">
            ветка {v.branch || '—'}
            {!v.remote.url ? ' · нет на GitHub' : ''}
            {v.ahead > 0 ? ` · не отправлено: ${v.ahead}` : ''}
            {v.behind > 0 ? ` · новое в GitHub: ${v.behind}` : ''}
          </Text>
        </Box>
        <Box flexDirection="row" gap="xs">
          <Button key="refresh" dimColor onPress={() => refresh($, { fetch: true })}>
            Обновить
          </Button>
          <Button key="reload-plugin" dimColor onPress={() => reloadPlugin($)}>
            Перезапустить
          </Button>
        </Box>
      </Box>

      {v.error !== '' && <Text color="error">{v.error}</Text>}

      {v.behind > 0 && (
        <Button key="pull" onPress={() => pull($)}>
          {`Получить из GitHub (${v.behind})`}
        </Button>
      )}

      {/* Sending sits above the list, so the button is in reach however many files changed. */}
      {(rv.isOpen || v.files.length > 0 || v.ahead > 0) && (
        <Box flexDirection="column" gap="sm">
          {rv.isOpen ? (
            // Step two of sending: the message to read and edit before anything is committed.
            <Box flexDirection="column" gap="xs" borderStyle="round" borderColor="suggestion" paddingX="sm" paddingY="xs">
              <Text weight="semibold">Проверьте описание ({rv.files} {rv.files === 1 ? 'файл' : 'файлов'})</Text>
              <Text dimColor size="caption">
                Его можно поправить. Первая строка — заголовок коммита.
              </Text>
              <Input
                key="review-message"
                value={rv.message}
                rows={6}
                onInput={value => update($, review, r => ({ ...r, message: value }))}
                onSubmit={() => confirmSend($)}
              />
              {/* In a narrow panel «Отмена» goes to the next line instead of being cut off. */}
              <Box flexDirection="row" flexWrap="wrap" gap="sm">
                <Button key="review-confirm" variant="primary" onPress={() => confirmSend($)}>
                  {working ? working : v.remote.url ? 'Подтвердить и отправить' : 'Подтвердить коммит'}
                </Button>
                <Button key="review-cancel" dimColor onPress={() => cancelSend($)}>
                  Отмена
                </Button>
              </Box>
            </Box>
          ) : (
            <Box flexDirection="column" gap="sm">
              {/* The caption sits on its own line above, so the field takes the full width. */}
              {v.files.length > 0 && (
                <Box flexDirection="column" gap="xs">
                  <Text dimColor size="caption">
                    Описание (необязательно)
                  </Text>
                  <Input
                    key="message"
                    placeholder="Пусто — описание составится само"
                    value={clean(await read($, draft))}
                    rows={2}
                    onInput={value => update($, draft, () => value)}
                    onSubmit={() => send($)}
                  />
                </Box>
              )}
              {/* While it works the button turns grey and says what it does; a press then does nothing. */}
              <Button key="send" variant={working ? 'secondary' : 'primary'} onPress={() => send($)}>
                {working ? `↻ ${working}` : v.remote.url ? 'Отправить в гит' : 'Сохранить коммит'}
              </Button>
            </Box>
          )}
        </Box>
      )}
      {noteRow}
      {/* What GitHub holds now: stays put, so a past send never reads as fresh news. */}
      {v.lastPushed.hash !== '' && (
        <Box flexDirection="column">
          <Text dimColor size="caption">
            <Text color="success">✓</Text> Последнее в GitHub · {v.lastPushed.date}
            {v.ahead > 0 ? ` · ещё не отправлено: ${v.ahead}` : ''}
          </Text>
          <Text dimColor size="caption" wrap="truncate-end">
            {v.lastPushed.subject}
          </Text>
        </Box>
      )}

      <Text weight="semibold">Изменения ({v.files.length})</Text>
      {v.files.length === 0 && <Text dimColor>Нет изменений — всё сохранено.</Text>}
      {v.files.length > 0 && (
        <Text dimColor size="caption">Нажмите на файл — откроется окно «Было / Стало».</Text>
      )}
      {v.files.slice(0, Math.min(showAll ? v.files.length : fileRoom, cap.files)).map(f => {
        const isOpen = sd.source === 'work' && sd.path === f.path
        const { name, dir } = splitPath(f.path)
        const isAsking = cfm.kind === 'discard' && cfm.path === f.path
        const isNew = f.code === '?' || f.code === 'A'
        return (
          <Box key={`file:${f.path}`} flexDirection="column">
            {fileLine(
              Box,
              Text,
              Button,
              `file-btn:${f.path}`,
              f.path,
              name,
              dir,
              isOpen,
              () => openWorkDiff($, f),
              <Box flexDirection="row" alignItems="center" gap="xs" paddingRight={1}>
                <Text color={codeColor(f.code)} size="caption">
                  {STATUS_LETTER[f.code] ?? f.code}
                </Text>
                <Button key={`discard:${f.path}`} plain dimColor onPress={() => ask($, 'discard', f.path)}>
                  ↺
                </Button>
              </Box>,
            )}
            {isAsking &&
              confirmRow(
                Box,
                Text,
                Button,
                `discard:${f.path}`,
                isNew
                  ? `Удалить новый файл ${name}? Его не было в git — вернуть будет нельзя.`
                  : `Вернуть ${name} как было? Ваши правки в нём пропадут.`,
                isNew ? 'Удалить' : 'Вернуть',
                () => discardFile($, f),
                () => update($, confirm, () => NO_CONFIRM),
              )}
          </Box>
        )
      })}
      {v.files.length > fileRoom && (
        <Button key="files-more" plain dimColor onPress={() => update($, showAllFiles, x => !x)}>
          {showAll ? '▴ Свернуть список' : `▾ и ещё ${v.files.length - fileRoom} — показать все`}
        </Button>
      )}
      {showAll && cap.files < v.files.length && (
        <Text dimColor size="caption" wrap="wrap">
          {`Показаны ${cap.files} из ${v.files.length}: больше в панель не помещается.`}
        </Text>
      )}

      {!v.remote.url && publishBlock}

      {/* The title and, beside it, a search over every commit's message (empty: the last 15). */}
      <Box flexDirection="row" alignItems="center" gap="sm">
        <Text weight="semibold">История</Text>
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Input
            key="history-search"
            placeholder="Поиск по коммитам"
            value={q}
            onInput={async value => {
              await update($, query, () => value)
              // Not awaited: typing never waits on git.
              void searchHistory($)
            }}
            onSubmit={() => searchHistory($, { now: true })}
          />
        </Box>
      </Box>
      {q !== '' && (
        <Box flexDirection="row" alignItems="center" gap="sm">
          <Text dimColor size="caption">
            {v.commits.length === 0 ? 'Ничего не нашлось.' : `Найдено: ${v.commits.length}${v.commits.length >= 50 ? '+' : ''}`}
          </Text>
          <Button
            key="history-search-clear"
            plain
            dimColor
            onPress={async () => {
              await update($, query, () => '')
              await searchHistory($, { now: true })
            }}
          >
            Сбросить поиск
          </Button>
        </Box>
      )}
      {v.commits.length === 0 && q === '' && <Text dimColor>Коммитов пока нет.</Text>}
      {v.commits.length > 0 && (
        <Text dimColor size="caption">Нажмите на коммит — откроются описание и файлы.</Text>
      )}
      {/* The history as a graph: a rail down the left, a dot per commit, and an
          opened commit's own branch inside it (├ each file, └ the last). */}
      {v.commits.slice(0, cap.commits).map((c, ci, shown) => {
        const isOpen = cv.hash === c.hash
        const isLast = ci === shown.length - 1
        const dot = c.isPushed ? 'merged' : 'warning'
        // An opened commit's rail is heavy and coloured from its title to its last file.
        const rail = isOpen ? '┃' : '│'
        const railColor = isOpen ? '#4f8cff' : undefined
        const bodyLines = cv.body
          .split('\n')
          .slice(1)
          .map(l => l.trimEnd())
          .filter((l, i, all) => l !== '' || (i > 0 && all[i - 1] !== ''))
          .flatMap(l => (l === '' ? [''] : wrapWords(l, Math.max(14, titleWidth - 4))))
        while (bodyLines.length > 0 && bodyLines[0] === '') bodyLines.shift()
        while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === '') bodyLines.pop()
        return (
          <Box key={`commit:${c.hash}`} flexDirection="column">
            {/* A button draws one line, so the title is cut into lines that fit,
                each one pressable and all in one hover group: a press anywhere on
                the title opens or closes it, and the whole title lights together. */}
            {wrapWords(c.subject, titleWidth).map((line, i) => {
              // The lines added and removed sit on the line below, so the title takes the full width.
              const content = (
                <Button
                  key={i === 0 ? `commit-btn:${c.hash}` : `commit-btn:${c.hash}:${i}`}
                  plain
                  hover={{ scope: `ct-${c.hash}`, color: 'text' }}
                  onPress={() => toggleCommit($, c.hash)}
                >
                  {i === 0 ? `${isOpen ? '▾' : '▸'} ${line}` : `   ${line}`}
                </Button>
              )
              return railRow(
                Box,
                Text,
                `t:${c.hash}:${i}`,
                i === 0 ? '●' : rail,
                i === 0 ? dot : railColor,
                content,
                undefined,
                `ct-${c.hash}`,
              )
            })}
            {railRow(
              Box,
              Text,
              `m:${c.hash}`,
              rail,
              railColor,
              <Text size="caption" wrap="truncate-end">
                {c.added > 0 && <Text color="diffAdded">+{c.added} </Text>}
                {c.removed > 0 && <Text color="diffRemoved">−{c.removed} </Text>}
                {(c.added > 0 || c.removed > 0) && <Text dimColor>· </Text>}
                {c.tags.map(tag => (
                  <Text color="suggestion" weight="bold">{`🏷 ${tag} · `}</Text>
                ))}
                <Text color={dot}>
                  {c.isPushed ? (c.pushedAt ? `в GitHub ${c.pushedAt}` : 'в GitHub') : 'не отправлен'}
                </Text>
              </Text>,
            )}
            {/* The repository, hash and date on a line of their own, so none is cut off. */}
            {railRow(
              Box,
              Text,
              `m2:${c.hash}`,
              rail,
              railColor,
              <Text size="caption" dimColor wrap="truncate-end">
                {repoLabel}
                {' · '}
                <Text mono>{c.hash}</Text>
                {/* When it was made; left out where it is the same minute it reached GitHub. */}
                {c.date !== c.pushedAt ? ` · создан ${c.date}` : ''}
              </Text>,
            )}
            {isOpen && (
              <Box flexDirection="column">
                {bodyLines.map((l, i) =>
                  railRow(
                    Box,
                    Text,
                    `b:${c.hash}:${i}`,
                    rail,
                    railColor,
                    <Text size="footnote" wrap="truncate-end">
                      {l === '' ? ' ' : l}
                    </Text>,
                    '│',
                  ),
                )}
                {v.remote.webUrl !== '' &&
                  railRow(
                    Box,
                    Text,
                    `l:${c.hash}`,
                    rail,
                    railColor,
                    <Link href={`${v.remote.webUrl}/commit/${c.hash}`} label="Открыть на GitHub" />,
                    '│',
                  )}
                {railRow(
                  Box,
                  Text,
                  `rb:${c.hash}`,
                  rail,
                  railColor,
                  <Button key={`rollback:${c.hash}`} plain dimColor onPress={() => ask($, 'rollback', '', c.hash)}>
                    ↺ Откатить проект к этому моменту
                  </Button>,
                  '│',
                )}
                {railRow(
                  Box,
                  Text,
                  `tg:${c.hash}`,
                  rail,
                  railColor,
                  <Button key={`tag:${c.hash}`} plain dimColor onPress={() => startTag($, c.hash)}>
                    🏷 Поставить версию
                  </Button>,
                  '│',
                )}
                {railRow(
                  Box,
                  Text,
                  `cp:${c.hash}`,
                  rail,
                  railColor,
                  <Button
                    key={`copy:${c.hash}`}
                    plain
                    dimColor
                    onPress={press => copyHash($, c.hash, (press as { surface?: string })?.surface)}
                  >
                    {`⧉ Скопировать номер ${c.hash}`}
                  </Button>,
                  '│',
                )}
                {td.hash === c.hash &&
                  railRow(
                    Box,
                    Text,
                    `tgf:${c.hash}`,
                    rail,
                    railColor,
                    <Box flexDirection="column" gap="xs" borderStyle="round" borderColor="suggestion" paddingX="sm" paddingY="xs">
                      <Text size="caption" wrap="wrap">
                        Версия отмечает этот коммит как выпуск (сайт, APK, EXE) — её видно здесь и на GitHub.
                      </Text>
                      <Input
                        key={`tag-name:${c.hash}`}
                        value={td.name}
                        placeholder="v1.0.0"
                        onInput={value => update($, tagDraft, d => ({ ...d, name: value }))}
                        onSubmit={() => createTag($)}
                      />
                      <Box flexDirection="row" flexWrap="wrap" gap="sm">
                        <Button key={`tag:${c.hash}:yes`} variant="primary" onPress={() => createTag($)}>
                          Поставить
                        </Button>
                        <Button key={`tag:${c.hash}:no`} dimColor onPress={() => update($, tagDraft, () => NO_TAG)}>
                          Отмена
                        </Button>
                      </Box>
                    </Box>,
                    '│',
                  )}
                {cfm.kind === 'rollback' &&
                  cfm.hash === c.hash &&
                  railRow(
                    Box,
                    Text,
                    `rbc:${c.hash}`,
                    rail,
                    railColor,
                    confirmRow(
                      Box,
                      Text,
                      Button,
                      `rollback:${c.hash}`,
                      `Вернуть все файлы проекта к версии ${c.hash}? История сохранится: откат появится в «Изменениях», ` +
                        'и в GitHub он уйдёт только после «Отправить в гит».',
                      'Откатить',
                      () => rollbackTo($, c.hash),
                      () => update($, confirm, () => NO_CONFIRM),
                    ),
                    '│',
                  )}
                {railRow(
                  Box,
                  Text,
                  `fh:${c.hash}`,
                  rail,
                  railColor,
                  <Text dimColor size="caption">
                    Файлы ({cv.files.length}) — нажмите, откроется «Было / Стало»
                  </Text>,
                  '│',
                )}
                {cv.files.map((cf, fi) => {
                  const isFileOpen = sd.source === 'commit' && sd.hash === c.hash && sd.path === cf.path
                  const isLastFile = fi === cv.files.length - 1
                  const { name, dir } = splitPath(cf.path)
                  return (
                    <Box key={`cfile:${c.hash}:${cf.path}`} flexDirection="column">
                      {railRow(
                        Box,
                        Text,
                        `f:${c.hash}:${cf.path}`,
                        rail,
                        railColor,
                        fileLine(
                          Box,
                          Text,
                          Button,
                          `cfile-btn:${c.hash}:${cf.path}`,
                          cf.path,
                          name,
                          dir,
                          isFileOpen,
                          () => openCommitDiff($, c.hash, cf.path),
                          // Going back to this version is offered only once the file is open
                          // (the person has seen «Было / Стало»), in place of its counts.
                          <Box flexDirection="row" alignItems="center" gap="xs" paddingRight={1}>
                            {isFileOpen && (
                              <Button
                                key={`restore:${c.hash}:${cf.path}`}
                                plain
                                dimColor
                                hover={{ scope: `rh:${c.hash}:${fi}`.slice(0, 64) }}
                                onPress={() => ask($, 'restoreFile', cf.path, c.hash)}
                              >
                                ↺
                              </Button>
                            )}
                            <Text size="caption">
                              {cf.added !== '' && <Text color="diffAdded">+{cf.added} </Text>}
                              {cf.removed !== '' && <Text color="diffRemoved">−{cf.removed}</Text>}
                            </Text>
                          </Box>,
                        ),
                        isLastFile ? '└' : '├',
                      )}
                      {/* What «↺ Вернуть» does, shown while the pointer is on it. */}
                      {isFileOpen && (
                        <Box display="none" hover={{ scope: `rh:${c.hash}:${fi}`, display: 'flex' }}>
                          {railRow(
                            Box,
                            Text,
                            `rh:${c.hash}:${cf.path}`,
                            rail,
                            railColor,
                            <Box paddingLeft={4} paddingRight={1}>
                              <Text dimColor size="caption" wrap="wrap">
                                Вернуть этот файл к виду из этого коммита. Меняется только он; правка
                                появится в «Изменениях», её можно отменить.
                              </Text>
                            </Box>,
                            '│',
                          )}
                        </Box>
                      )}
                      {cfm.kind === 'restoreFile' &&
                        cfm.hash === c.hash &&
                        cfm.path === cf.path &&
                        railRow(
                          Box,
                          Text,
                          `rfc:${c.hash}:${cf.path}`,
                          rail,
                          railColor,
                          confirmRow(
                            Box,
                            Text,
                            Button,
                            `restore:${c.hash}:${cf.path}`,
                            `Вернуть ${name} к версии ${c.hash}? Текущее содержимое файла заменится; ` +
                              'изменение появится в «Изменениях».',
                            'Вернуть',
                            () => restoreFileTo($, c.hash, cf.path),
                            () => update($, confirm, () => NO_CONFIRM),
                          ),
                          '│',
                        )}
                    </Box>
                  )
                })}
              </Box>
            )}
            {!isLast && railRow(Box, Text, `g:${c.hash}`, '│', undefined, <Text size="caption">{' '}</Text>)}
          </Box>
        )
      })}
      {cap.commits < v.commits.length && (
        <Text dimColor size="caption" wrap="wrap">
          {`Показаны ${cap.commits} из ${v.commits.length} коммитов: больше в панель не помещается. Найдите нужный через поиск.`}
        </Text>
      )}
    </Box>
  )
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    sessionFolder = e.cwd ?? ''
    // A reload runs this again: a note from before it (such as «press Enter to restart») is stale.
    await update($, note, () => NO_NOTE)
    await $.command.register({
      name: 'git',
      description: 'Открыть панель Git: изменения, отправка в гит, история',
    })
    void (async () => {
      await $.ui.open({ id: PANE, title: TITLE })
      await refresh($)
    })()
    return started
  })

  on('command.run', { command: 'git' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    await refresh($)
    return { text: 'Панель Git открыта.' }
  })

  // Files change when Claude edits or runs commands: keep the list current.
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    if (['Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit'].includes(e.tool)) {
      void refresh($)
    }
    return ran
  })

  // A one-line band above the prompt: branch and pending changes at a glance,
  // and a button that opens the Git panel.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const v = await read($, view)
    const working = await read($, busy)
    const open = () => $.ui.open({ id: PANE, title: TITLE, focus: true })

    const changes = v.files.length
    const word = changes % 10 === 1 && changes % 100 !== 11
      ? 'изменение'
      : [2, 3, 4].includes(changes % 10) && ![12, 13, 14].includes(changes % 100)
        ? 'изменения'
        : 'изменений'

    return (
      <Box flexDirection="row" alignItems="center" gap="sm">
        {v.hasRepo ? (
          <Text size="caption">
            <Text dimColor>⎇ </Text>
            <Text>{v.branch || '—'}</Text>
            {changes > 0 ? (
              <Text color="warning">{` · ${changes} ${word}`}</Text>
            ) : (
              <Text dimColor> · всё сохранено</Text>
            )}
            {v.ahead > 0 && <Text color="warning">{` · не отправлено: ${v.ahead}`}</Text>}
            {v.behind > 0 && <Text color="suggestion">{` · новое в GitHub: ${v.behind}`}</Text>}
            {working !== '' && <Text dimColor>{` · ${working}`}</Text>}
          </Text>
        ) : (
          <Text size="caption" dimColor>
            ⎇ папка не в git
          </Text>
        )}
        <Button key="band-open-git" plain onPress={open}>
          Git
        </Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: DIFF_PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    return renderSide($, Box, Text, Button, await read($, sideDiff), await read($, explain))
  })

  // A throw while drawing would leave the pane blank. Show what went wrong instead,
  // and change no state here: a write from inside a drawing asks for another drawing,
  // which would throw again and redraw without end, so no press could land.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    try {
      let tree = await drawPane($, e)
      // The app draws nothing for a pane past 100,000 characters: a long history
      // or list of changes is cut until the drawing fits, and the panel says so.
      try {
        const v = await read($, view)
        const cap: PaneCap = { commits: v.commits.length, files: v.files.length }
        for (let tries = 0; tries < 10 && JSON.stringify(tree).length > PANE_BUDGET; tries++) {
          if (cap.commits > 3) cap.commits = Math.floor(cap.commits * 0.6)
          else if (cap.files > 5) cap.files = Math.floor(cap.files * 0.6)
          else if (cap.commits > 0) cap.commits -= 1
          else break
          tree = await drawPane($, e, cap)
        }
      } catch {}
      return tree
    } catch (err) {
      const { Box, Text, Button } = $.ui.resolve(e)
      const stack = String((err as any)?.stack ?? '').split('\n').slice(0, 6).join('\n')
      return (
        <Box flexDirection="column" gap="xs">
          <Text color="error" wrap="wrap">Панель Git не смогла отрисоваться.</Text>
          <Text wrap="wrap">{String((err as any)?.message ?? err)}</Text>
          {stack !== '' && <Text dimColor wrap="wrap">{stack}</Text>}
          <Button key="reset-pane" onPress={() => resetPane($)}>
            Сбросить панель
          </Button>
        </Box>
      )
    }
  })
}
