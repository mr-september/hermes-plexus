/**
 * Where skills come from, and the store the workspace reads them through.
 *
 * Two read-only sources. By default the Hermes backend: its skill catalog plus each SKILL.md's text, through the
 * SDK. `ctx.files` cannot serve this, because Hermes never grants a plugin a folder inside its own home, which is
 * where skills live. Optionally, a skills folder outside the Hermes home that the user grants.
 */

import { NO_ACCESS, type VaultFs } from './files'
import type { PrefsStore } from './prefs'
import { normalizeSlashes } from './model'
import {
  EXCLUDED_SKILL_DIRS,
  indexSkills,
  isExcludedSkillPath,
  parseSkill,
  skillCollisions,
  type SkillDoc,
  type SkillIndex
} from './skills'
import { readNote, scanVault, type ScanWarning } from './vault-fs'

/** Folder reads go to the app's main process and can run wide. */
const FOLDER_CONCURRENCY = 8
/**
 * `learning.detail` is not one of the gateway's background handlers, so a wide burst would queue chat traffic behind
 * it. Two in flight keeps the wait for anything else short, at the price of a slower first load.
 */
const BACKEND_CONCURRENCY = 2

/** The two Hermes calls the backend source needs. */
export interface SkillCatalog {
  /** The SKILL.md text for a skill name or `category/folder`. */
  detail: (
    id: string
  ) => Promise<{ content?: null | string; id?: null | string; kind?: null | string; message?: null | string; ok: boolean }>
  list: () => Promise<{ category?: null | string; name: string; path?: null | string }[]>
}

export interface SkillLoad {
  /** Lookups that answered with another skill's document, or one already taken by another skill. */
  collisions: string[]
  docs: SkillDoc[]
  /** Skills the source listed whose text could not be read. */
  failed: number
  /** Parts of a skills folder the scan did not cover, so skills may be missing. */
  warnings: ScanWarning[]
}

export const SKILLS_UNAVAILABLE = 'unavailable'

/** Ids the gateway resolves to a memory chunk rather than a skill; they are never requested. */
const MEMORY_PREFIX = 'memory:'

/** True once a newer load has replaced this one: no further reads are started. */
type Stale = () => boolean

const never: Stale = () => false

async function mapLimit<T, R>(items: readonly T[], limit: number, stale: Stale, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0

  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length && !stale()) {
        const at = next++

        out[at] = await fn(items[at]!)
      }
    })
  )

  return out
}

/** Upstream truncates the names it lists to this length. */
const NAME_LENGTH = 64

type CatalogRow = Awaited<ReturnType<SkillCatalog['list']>>[number]

/**
 * Whether the document answering lookup `id` is the skill `row` lists. The listed name is the declared one, except
 * that upstream lists a skill whose name is taken by its path relative to the skills root; then only the exact
 * lookup by that path vouches for it.
 */
function isListed(doc: SkillDoc, row: CatalogRow, id: string): boolean {
  if (row.name.includes('/') && id === row.name && normalizeSlashes(row.path ?? '').endsWith(`/${row.name}`)) {
    return true
  }

  return parseSkill(doc).name.slice(0, NAME_LENGTH) === row.name.trim().slice(0, NAME_LENGTH)
}

export async function loadFromHermes(catalog: SkillCatalog, stale: Stale = never): Promise<SkillLoad> {
  const rows = (await catalog.list()).filter(row => !isExcludedSkillPath(row.path ?? ''))

  const found = await mapLimit(rows, BACKEND_CONCURRENCY, stale, async row => {
    const parts = (row.path ?? '').split(/[\\/]+/).filter(Boolean)
    const dir = parts[parts.length - 1] ?? row.name
    // `category/folder` names one skill even when two share a name; the plain name covers external skill folders.
    const qualified = parts.length > 1 ? parts.slice(-2).join('/') : row.name
    const ids = row.name.includes('/') ? [row.name, qualified] : [qualified, row.name]
    let mismatch: null | string = null

    for (const id of new Set(ids)) {
      if (stale() || id.startsWith(MEMORY_PREFIX)) {
        continue
      }

      try {
        const res = await catalog.detail(id)

        // Older gateways send no `kind` or `id`; one that does must say this is the skill that was asked for.
        if (res.ok && (res.kind ?? 'skill') === 'skill' && (res.id ?? id) === id && typeof res.content === 'string') {
          const doc = { category: row.category ?? '', dir, text: res.content }

          if (isListed(doc, row, id)) {
            return { doc, id, row }
          }

          mismatch = id
        }
      } catch {
        // Try the next id; a skill that answers to neither is counted as failed.
      }
    }

    return { doc: null, id: mismatch, row }
  })

  const docs: SkillDoc[] = []
  const collisions: string[] = []
  const taken = new Map<string, string>()
  let failed = 0

  // In list order, so which of two skills keeps a shared lookup does not depend on which answered first.
  for (const item of found) {
    // A superseded load leaves holes; it is never published.
    if (!item) {
      failed++

      continue
    }

    const { doc, id, row } = item
    const key = row.path || row.name

    if (doc && (taken.get(id!) ?? key) === key) {
      taken.set(id!, key)
      docs.push(doc)
    } else if (id !== null) {
      collisions.push(id)
    } else {
      failed++
    }
  }

  return { collisions, docs, failed, warnings: [] }
}

/** Every SKILL.md under a granted folder. Dot folders and dependency trees are not walked. */
export async function loadFromFolder(fs: VaultFs, root: string, stale: Stale = never): Promise<SkillLoad> {
  const scan = await scanVault(fs, root, EXCLUDED_SKILL_DIRS)

  if (!scan.ok) {
    throw new Error(scan.error)
  }

  const rootName = root.split(/[\\/]+/).filter(Boolean).pop() ?? ''

  const found = await mapLimit(
    scan.notes.filter(note => /(^|\/)SKILL\.md$/i.test(note.rel)),
    FOLDER_CONCURRENCY,
    stale,
    async note => {
      const res = await readNote(fs, note.path)
      const parts = note.rel.split('/')

      return res.ok
        ? { category: parts.length >= 3 ? parts[0]! : '', dir: parts[parts.length - 2] ?? rootName, text: res.text }
        : null
    }
  )

  const docs = found.filter((doc): doc is SkillDoc => doc !== null)

  return { collisions: [], docs, failed: found.length - docs.length, warnings: scan.warnings }
}

export interface SkillState {
  collisions: string[]
  error?: string
  failed: number
  skills: SkillIndex[]
  status: 'error' | 'idle' | 'loading' | 'ready'
  warnings: ScanWarning[]
}

const IDLE: SkillState = { collisions: [], failed: 0, skills: [], status: 'idle', warnings: [] }

/** Loads on first demand (nothing is read while only notes are shown) and again on request or a new skills folder. */
export class SkillStore {
  private state: SkillState = IDLE
  private listeners = new Set<() => void>()
  private token = 0
  private loadedRoot: null | string = null

  constructor(
    private fs: VaultFs,
    private prefs: PrefsStore,
    private catalog: null | SkillCatalog
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)

    return () => void this.listeners.delete(listener)
  }

  get = (): SkillState => this.state

  private patch(next: SkillState): void {
    this.state = next
    this.listeners.forEach(listener => listener())
  }

  /**
   * Abandon a running load: it starts no further reads and publishes nothing, and the next load starts over. Calls
   * already sent cannot be recalled. A finished load is left as it is.
   */
  cancel(): void {
    if (this.state.status !== 'loading') {
      return
    }

    this.token++
    this.loadedRoot = null
    this.patch(IDLE)
  }

  /**
   * Load unless the current folder is already loaded (or loading); `force` reads again. A new load never waits for the
   * one it replaces, so a call that hangs there cannot hold it up.
   */
  async load(force = false): Promise<void> {
    const root = this.prefs.get().skillsRoot

    if (!force && root === this.loadedRoot) {
      return
    }

    // Skills of another folder must not linger under the new one; a reload keeps the old graph until it is done.
    const kept = root === this.loadedRoot ? this.state.skills : []
    const token = ++this.token
    const stale = () => token !== this.token

    this.loadedRoot = root
    this.patch({ collisions: [], failed: 0, skills: kept, status: 'loading', warnings: [] })

    try {
      if (!root && !this.catalog) {
        throw new Error(SKILLS_UNAVAILABLE)
      }

      const { collisions, docs, failed, warnings } = root
        ? await loadFromFolder(this.fs, root, stale)
        : await loadFromHermes(this.catalog!, stale)

      if (!stale()) {
        this.patch({
          collisions: [...new Set([...collisions, ...skillCollisions(docs)])],
          failed,
          skills: indexSkills(docs),
          status: 'ready',
          warnings
        })
      }
    } catch (error) {
      if (!stale()) {
        const message = error instanceof Error ? error.message : String(error)

        // The backend's skills follow the active profile, which this store cannot see: after a failure the old graph
        // may be another profile's, so drop it and let the next load try again. A granted folder's graph is its own.
        if (!root) {
          this.loadedRoot = null
        }

        const code = message === NO_ACCESS ? NO_ACCESS : message

        this.patch({ collisions: [], error: code, failed: 0, skills: root ? kept : [], status: 'error', warnings: [] })
      }
    }
  }
}
