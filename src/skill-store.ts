/**
 * Where skills come from, and the store the workspace reads them through.
 *
 * Two read-only sources. By default the Hermes backend: its skill catalog plus each SKILL.md's text, through the
 * SDK. `ctx.files` cannot serve this, because Hermes never grants a plugin a folder inside its own home, which is
 * where skills live. Optionally, a skills folder outside the Hermes home that the user grants.
 */

import { NO_ACCESS, type VaultFs } from './files'
import type { PrefsStore } from './prefs'
import { EXCLUDED_SKILL_DIRS, indexSkills, isExcludedSkillPath, type SkillDoc, type SkillIndex } from './skills'
import { readNote, scanVault } from './vault-fs'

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
  detail: (id: string) => Promise<{ content?: null | string; kind?: null | string; message?: null | string; ok: boolean }>
  list: () => Promise<{ category?: null | string; name: string; path?: null | string }[]>
}

export interface SkillLoad {
  docs: SkillDoc[]
  /** Skills the source listed whose text could not be read. */
  failed: number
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

const collect = (found: readonly (null | SkillDoc)[]): SkillLoad => {
  const docs = found.filter((doc): doc is SkillDoc => doc !== null)

  return { docs, failed: found.length - docs.length }
}

export async function loadFromHermes(catalog: SkillCatalog, stale: Stale = never): Promise<SkillLoad> {
  const rows = (await catalog.list()).filter(row => !isExcludedSkillPath(row.path ?? ''))

  const found = await mapLimit(rows, BACKEND_CONCURRENCY, stale, async row => {
    const parts = (row.path ?? '').split(/[\\/]+/).filter(Boolean)
    const dir = parts[parts.length - 1] ?? row.name

    // `category/folder` names one skill even when two share a name; the plain name covers external skill folders.
    for (const id of parts.length > 1 ? [parts.slice(-2).join('/'), row.name] : [row.name]) {
      if (stale() || id.startsWith(MEMORY_PREFIX)) {
        continue
      }

      try {
        const res = await catalog.detail(id)

        // Older gateways send no `kind`; one that does must say this is a skill.
        if (res.ok && (res.kind ?? 'skill') === 'skill' && typeof res.content === 'string') {
          return { category: row.category ?? '', dir, text: res.content }
        }
      } catch {
        // Try the next id; a skill that answers to neither is counted as failed.
      }
    }

    return null
  })

  return collect(found)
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

  return collect(found)
}

export interface SkillState {
  error?: string
  failed: number
  skills: SkillIndex[]
  status: 'error' | 'idle' | 'loading' | 'ready'
}

const IDLE: SkillState = { failed: 0, skills: [], status: 'idle' }

/** Loads on first demand (nothing is read while only notes are shown) and again on request or a new skills folder. */
export class SkillStore {
  private state: SkillState = IDLE
  private listeners = new Set<() => void>()
  private token = 0
  private loadedRoot: null | string = null
  /** The tail of the backend loads, which run one at a time so reloads never add to the calls in flight. */
  private backend: Promise<unknown> = Promise.resolve()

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

  /** Read from Hermes once any earlier load has let go; a load superseded while waiting reads nothing. */
  private fromBackend(catalog: SkillCatalog, stale: Stale): Promise<SkillLoad> {
    const run = this.backend.then(() => (stale() ? { docs: [], failed: 0 } : loadFromHermes(catalog, stale)))

    this.backend = run.catch(() => undefined)

    return run
  }

  /** Load unless the current folder is already loaded (or loading); `force` reads again. */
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
    this.patch({ failed: 0, skills: kept, status: 'loading' })

    try {
      if (!root && !this.catalog) {
        throw new Error(SKILLS_UNAVAILABLE)
      }

      const { docs, failed } = root
        ? await loadFromFolder(this.fs, root, stale)
        : await this.fromBackend(this.catalog!, stale)

      if (!stale()) {
        this.patch({ failed, skills: indexSkills(docs), status: 'ready' })
      }
    } catch (error) {
      if (!stale()) {
        const message = error instanceof Error ? error.message : String(error)

        // The backend's skills follow the active profile, which this store cannot see: after a failure the old graph
        // may be another profile's, so drop it and let the next load try again. A granted folder's graph is its own.
        if (!root) {
          this.loadedRoot = null
        }

        this.patch({ error: message === NO_ACCESS ? NO_ACCESS : message, failed: 0, skills: root ? kept : [], status: 'error' })
      }
    }
  }
}
