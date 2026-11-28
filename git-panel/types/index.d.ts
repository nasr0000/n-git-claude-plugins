export type GitFile = { code: string; path: string }

export type GitCommit = {
  hash: string
  date: string
  subject: string
  isPushed: boolean
  /** When this computer saw it reach GitHub ('29.11 00:21'), from the branch's reflog; '' unknown. */
  pushedAt: string
  files: number
  added: number
  removed: number
  /** Versions (git tags) on this commit, e.g. ['v1.2']. */
  tags: string[]
}

/** A version being named for a commit: '' hash when none is being set. */
export type GitTagDraft = { hash: string; name: string }

/** Where the project lives on GitHub; empty strings when it has no remote. */
export type GitRemote = { slug: string; url: string; webUrl: string }

export type GitView = {
  /** The newest commit GitHub holds, as git last fetched or pushed it; '' hash when none. */
  lastPushed: { hash: string; date: string; subject: string }
  /** False: the folder is not a git repository yet. */
  hasRepo: boolean
  /** The session's folder (shown and used when there is no repository yet). */
  folder: string
  branch: string
  ahead: number
  behind: number
  hasUpstream: boolean
  remote: GitRemote
  files: GitFile[]
  commits: GitCommit[]
  error: string
}

export type GitNote = { text: string; isError: boolean }

/** One diff line; a hunk carries where it starts in the old and new file. */
export type DiffLine = {
  kind: 'add' | 'del' | 'ctx' | 'hunk' | 'note'
  text: string
  oldStart?: number
  newStart?: number
}

/** One row of the side-by-side window: before on the left, after on the right. */
export type SideRow = {
  kind: 'hunk' | 'same' | 'change' | 'note'
  left: string
  right: string
  /** 0 where that side has no line in this row. */
  leftNo: number
  rightNo: number
}

/** What the "Было / Стало" window shows. */
export type SideDiff = {
  /** 'work': a changed file in the folder; 'commit': a file inside a commit. */
  source: '' | 'work' | 'commit'
  path: string
  hash: string
  code: string
  rows: SideRow[]
  added: number
  removed: number
}

export type CommitFile = { path: string; added: string; removed: string }

/** The commit shown open: its full message, its files, and one file's diff. */
export type CommitView = {
  hash: string
  body: string
  files: CommitFile[]
  filePath: string
  lines: DiffLine[]
}

export type GhRepo = { slug: string; url: string; isPrivate: boolean }

/** Setting up a folder with no repository, or publishing one with no GitHub. */
export type GitSetup = {
  /** '' main view, 'connect' choosing an existing GitHub repository. */
  mode: '' | 'connect'
  /** GitHub CLI signed in: its login, else ''. */
  ghUser: string
  ghChecked: boolean
  repos: GhRepo[]
  repoName: string
  isPrivate: boolean
  url: string
}

/**
 * The commit waiting for the person's OK: its message, written or typed,
 * which they can edit before it is committed and pushed.
 */
export type GitReview = { isOpen: boolean; message: string; files: number }

/** An action that changes files, waiting for a second press to confirm. */
export type GitConfirm = {
  /** 'discard': undo a file's changes; 'restoreFile': a file back to a commit; 'rollback': the whole project back to a commit. */
  kind: '' | 'discard' | 'restoreFile' | 'rollback'
  path: string
  hash: string
}

/**
 * Short explanations of a diff's changed blocks, each written by a model when
 * the person asks for that block. `key` names the diff they belong to.
 */
export type GitExplain = {
  key: string
  /** By block number; '' (or missing) where none was asked for yet. */
  notes: string[]
  /** Blocks whose note is being written now. */
  working: number[]
  /** The last failure, shown once; '' when none. */
  error: string
}

declare module 'claude-code' {
  interface PluginState {
    'git-panel': {
      view: Shaped<GitView>
      busy: Shaped<string>
      note: Shaped<GitNote>
      sideDiff: Shaped<SideDiff>
      commitView: Shaped<CommitView>
      draft: Shaped<string>
      setup: Shaped<GitSetup>
      review: Shaped<GitReview>
      confirm: Shaped<GitConfirm>
      query: Shaped<string>
      tagDraft: Shaped<GitTagDraft>
      /** True: «Изменения» lists every file, not only the first few. */
      showAllFiles: Shaped<boolean>
      explain: Shaped<GitExplain>
    }
  }
}
