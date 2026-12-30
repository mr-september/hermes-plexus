/**
 * Pure skill model: SKILL.md frontmatter, the three skill edge kinds and the graph each view draws.
 * No DOM, no disk, no SDK — all unit-tested.
 *
 * The frontmatter schema follows upstream Hermes (`agent/learning_graph.py`): a field is read from the
 * top level or from `metadata.hermes.<field>`, and declared `related_skills` is the structural
 * skill-to-skill relation.
 */

import { CORE_SCHEMA, load } from 'js-yaml'

import {
  extractWikilinks,
  type GraphEdge,
  type GraphNode,
  linkResolver,
  normalizeSlashes,
  type VaultGraph
} from './model'

export type GraphViewMode = 'both' | 'notes' | 'skills'

/** Namespace of skill node ids and of their category "folders". A vault path cannot contain `:` on Windows. */
export const SKILL_PREFIX = 'skill:'

/** Directories that hold no live skills (archives, backups, dependency trees). */
export const EXCLUDED_SKILL_DIRS = ['.archive', '.curator_backups', '.hub', '.locks', 'node_modules', 'venv', 'site-packages', '__pycache__']

export const isExcludedSkillPath = (path: string): boolean =>
  normalizeSlashes(path)
    .split('/')
    .some(part => EXCLUDED_SKILL_DIRS.includes(part.toLowerCase()))

/** One SKILL.md as a source found it. */
export interface SkillDoc {
  category: string
  /** The skill's folder name, the fallback for `name`. */
  dir: string
  text: string
}

export interface SkillIndex {
  category: string
  description: string
  id: string
  /** Wikilink targets in the body. */
  links: string[]
  name: string
  /** Absolute Windows `.md` paths anywhere in the body; those under the vault become edges. */
  paths: string[]
  /** Declared `related_skills`, as written. */
  related: string[]
  tags: string[]
}

type Fields = Record<string, unknown>

const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

// The header is optional so that two adjacent fences read as an empty one rather than running on to a later `---`.
const FRONTMATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n|$)/

/** Frontmatter fields and body. YAML that does not parse falls back to `key: value` lines, as upstream does. */
export function parseSkillFrontmatter(text: string): { body: string; fields: Fields } {
  const clean = text.replace(/^\uFEFF/, '')
  const match = FRONTMATTER.exec(clean)

  if (!match) {
    return { body: clean, fields: {} }
  }

  const body = clean.slice(match[0].length)

  try {
    // No timestamp type: a date-like value stays the text that was written, as it does once upstream stringifies it.
    const parsed = load(match[1] ?? '', { schema: CORE_SCHEMA })

    return { body, fields: isRecord(parsed) ? parsed : {} }
  } catch {
    const fields: Fields = {}

    for (const line of (match[1] ?? '').split(/\r?\n/)) {
      const at = line.indexOf(':')

      // An indented line belongs to some nested block; flattened, it would pose as a field of the skill.
      if (at >= 0 && !/^\s/.test(line)) {
        fields[line.slice(0, at).trim()] = line.slice(at + 1).trim()
      }
    }

    return { body, fields }
  }
}

/** Top-level `key`, else `metadata.hermes.<key>`. */
function field(fields: Fields, key: string): unknown {
  const top = fields[key]

  if (top && !(Array.isArray(top) && top.length === 0)) {
    return top
  }

  const meta = fields.metadata
  const hermes = isRecord(meta) ? meta.hermes : undefined

  return isRecord(hermes) ? hermes[key] : undefined
}

/** A list, or a comma-separated string (optionally bracketed, as the line fallback leaves it). */
function stringList(raw: unknown): string[] {
  const items = typeof raw === 'string' ? raw.replace(/^\[|\]$/g, '').split(',') : Array.isArray(raw) ? raw : []

  return items
    .filter(item => ['boolean', 'number', 'string'].includes(typeof item))
    .map(item => text(item).trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean)
}

/** A YAML scalar as upstream's `str()` writes it. */
const text = (raw: unknown): string => (typeof raw === 'boolean' ? (raw ? 'True' : 'False') : String(raw))

/** A scalar field; `false` and `0` count as absent, as upstream's `value or fallback` has it. */
const scalar = (raw: unknown): string => (raw && typeof raw !== 'object' ? text(raw).trim() : '')

/** A drive letter and the separator after it. */
const DRIVE = /(?<![A-Za-z])[A-Za-z]:(?=[\\/])/g
/** What can follow the drive in one path: spaces and apostrophes are legal in note names. */
const PATH_REST = /[^\r\n"`<>|*?:]*/y
/** `.md` that turns out to be part of a longer extension (`.md.bak`, `.mdx`). */
const LONGER_EXTENSION = /^\.md(?:\.\w+|[\w-]+)(?![\w.\\/-])/i
/** `.md` that the name runs on past, or a folder named like `B.md` with a note further down. */
const PATH_GOES_ON = /^\.md(?:[\w-]|\.\w|[\\/]+.*?\.md(?![\w-]))/i

/** The `.md` path at the start of `candidate`, or null when it is not a note's. */
function cutAtNote(candidate: string): null | string {
  for (const { index } of candidate.matchAll(/\.md/gi)) {
    const tail = candidate.slice(index)

    if (LONGER_EXTENSION.test(tail)) {
      return null
    }

    if (!PATH_GOES_ON.test(tail)) {
      return candidate.slice(0, index + 3)
    }
  }

  return null
}

/** Whether the unbroken text before a drive letter makes it part of a URL. A `file:` URL names a real file. */
function inWebUrl(before: string): boolean {
  const run = before.split(/[\s"`<>]/).pop()!
  const at = run.indexOf('://')

  return at >= 0 && !/(?<![a-z0-9+.-])file$/i.test(run.slice(0, at))
}

/** Absolute Windows `.md` paths, forward-slashed and de-duplicated. Code is scanned too: paths usually sit in it. */
export function extractMdPaths(text: string): string[] {
  const found: string[] = []

  for (const { 0: drive, index } of text.matchAll(DRIVE)) {
    PATH_REST.lastIndex = index + drive.length

    const path = cutAtNote(drive + PATH_REST.exec(text)![0])

    // In a single-quoted path, an apostrophe that does not sit inside a word closed the quote before this `.md`.
    if (path && !(text[index - 1] === "'" && /'(?!\w)/.test(path)) && !inWebUrl(text.slice(0, index))) {
      found.push(normalizeSlashes(path).replace(/\/{2,}/g, '/'))
    }
  }

  return [...new Set(found)]
}

/**
 * A name may contain `/`, which would collapse category `a` + name `b/c` onto category `a/b` + name `c`. It is
 * escaped, so the last `/` of an id always ends the category and two different pairs never share an id.
 */
export const skillId = (category: string, name: string): string =>
  `${SKILL_PREFIX}${category}/${name.replace(/%/g, '%25').replace(/\//g, '%2F')}`

export function parseSkill(doc: SkillDoc): SkillIndex {
  const { body, fields } = parseSkillFrontmatter(doc.text)
  const name = scalar(fields.name) || doc.dir
  const category = doc.category || 'general'

  return {
    category,
    description: scalar(fields.description),
    id: skillId(category, name),
    links: extractWikilinks(body),
    name,
    paths: extractMdPaths(body),
    related: stringList(field(fields, 'related_skills')),
    tags: [...new Set(stringList(field(fields, 'tags')).map(tag => tag.replace(/^#/, '').toLowerCase()))]
  }
}

/** Ids that two documents with different text collapse onto; `indexSkills` keeps only the first of each. */
export function skillCollisions(docs: readonly SkillDoc[]): string[] {
  const texts = new Map<string, string>()
  const collisions = new Set<string>()

  for (const doc of docs) {
    const { id } = parseSkill(doc)
    const first = texts.get(id)

    if (first === undefined) {
      texts.set(id, doc.text)
    } else if (first !== doc.text) {
      collisions.add(id)
    }
  }

  return [...collisions]
}

/** Parse every document; the first of two with the same id wins. Sorted by id, so the graph is stable. */
export function indexSkills(docs: readonly SkillDoc[]): SkillIndex[] {
  const byId = new Map<string, SkillIndex>()

  for (const doc of docs) {
    const skill = parseSkill(doc)

    if (!byId.has(skill.id)) {
      byId.set(skill.id, skill)
    }
  }

  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

/** Name → the skills declaring it, for names more than one skill declares. A bare reference picks the first by id. */
export function sharedNames(skills: readonly SkillIndex[]): Map<string, string[]> {
  const byName = new Map<string, string[]>()

  for (const skill of skills) {
    byName.set(skill.name, [...(byName.get(skill.name) ?? []), skill.id])
  }

  return new Map([...byName].filter(([, ids]) => ids.length > 1))
}

const pairKey = (a: string, b: string): string => (a < b ? `${a}\0${b}` : `${b}\0${a}`)

/**
 * Undirected `related_skills` edges where both skills exist, de-duplicated in first-seen order, self-links dropped.
 * A name that matches no skill is returned as dangling for the skill that declared it.
 */
export function relatedEdges(skills: readonly SkillIndex[]): { dangling: Map<string, string[]>; edges: GraphEdge[] } {
  const byName = new Map<string, string>()

  for (const skill of skills) {
    if (!byName.has(skill.name)) {
      byName.set(skill.name, skill.id)
    }
  }

  const dangling = new Map<string, string[]>()
  const edges: GraphEdge[] = []
  const seen = new Set<string>()

  for (const skill of skills) {
    for (const name of new Set(skill.related)) {
      if (name === skill.name) {
        continue
      }

      const target = byName.get(name)

      if (!target) {
        dangling.set(skill.id, [...(dangling.get(skill.id) ?? []), name])

        continue
      }

      const key = pairKey(skill.id, target)

      if (target !== skill.id && !seen.has(key)) {
        seen.add(key)
        edges.push({ kind: 'related', source: skill.id, target })
      }
    }
  }

  return { dangling, edges }
}

/**
 * The part of an absolute path after the vault folder's name (`…/HermesMemory/A/B.md` → `A/B.md`), or null when the
 * path does not pass through a folder of that name. Matching the name rather than the whole root lets a path written
 * for another user or machine still resolve.
 */
export function vaultRelOfPath(path: string, vaultRoot: string): null | string {
  const name = normalizeSlashes(vaultRoot).replace(/\/+$/, '').split('/').pop()?.toLowerCase()

  if (!name) {
    return null
  }

  const parts = normalizeSlashes(path).split('/')
  const at = parts.map(part => part.toLowerCase()).lastIndexOf(name)

  return at < 0 || at === parts.length - 1 ? null : parts.slice(at + 1).join('/')
}

export interface NoteTargets {
  edges: GraphEdge[]
  unresolvedLinks: string[]
  unresolvedPaths: string[]
}

/**
 * A skill's edges into the vault: body wikilinks (resolved exactly as vault wikilinks are) and absolute paths into
 * the vault (which must name a note exactly). One edge per note; a wikilink wins over a path to the same note.
 */
export function noteEdges(
  skill: SkillIndex,
  resolve: (target: string) => string | undefined,
  relsByLower: ReadonlyMap<string, string>,
  vaultRoot: string
): NoteTargets {
  const targets = new Map<string, 'link' | 'path'>()
  const unresolvedLinks = new Set<string>()
  const unresolvedPaths = new Set<string>()

  for (const link of skill.links) {
    const rel = resolve(link)

    if (rel) {
      targets.set(rel, 'link')
    } else {
      unresolvedLinks.add(link)
    }
  }

  for (const path of skill.paths) {
    const inVault = vaultRelOfPath(path, vaultRoot)

    if (inVault === null) {
      continue
    }

    const rel = relsByLower.get(inVault.toLowerCase())

    if (!rel) {
      unresolvedPaths.add(path)
    } else if (!targets.has(rel)) {
      targets.set(rel, 'path')
    }
  }

  return {
    edges: [...targets].map(([target, kind]) => ({ kind, source: skill.id, target })),
    unresolvedLinks: [...unresolvedLinks],
    unresolvedPaths: [...unresolvedPaths]
  }
}

/**
 * The graph a view mode draws. `notes` returns the vault graph itself, untouched. Degrees count the edges the view
 * actually has, so a note's radius grows with its skill links only where those are drawn.
 */
export function buildViewGraph(
  vault: VaultGraph,
  skills: readonly SkillIndex[],
  mode: GraphViewMode,
  vaultRoot: string
): VaultGraph {
  if (mode === 'notes') {
    return vault
  }

  const related = relatedEdges(skills)
  const rels = vault.nodes.map(node => node.id)
  const resolve = linkResolver(rels)
  const relsByLower = new Map(rels.map(rel => [rel.toLowerCase(), rel]))
  const toNotes = skills.map(skill => noteEdges(skill, resolve, relsByLower, vaultRoot))
  const skillEdges = mode === 'both' ? [...related.edges, ...toNotes.flatMap(item => item.edges)] : related.edges
  const edges = mode === 'both' ? [...vault.edges, ...skillEdges] : skillEdges
  const degree = new Map<string, number>()

  for (const { source, target } of skillEdges) {
    degree.set(source, (degree.get(source) ?? 0) + 1)
    degree.set(target, (degree.get(target) ?? 0) + 1)
  }

  const shared = sharedNames(skills)

  const skillNodes: GraphNode[] = skills.map((skill, index) => ({
    ambiguousRelated: [...new Set(skill.related)].filter(name => name !== skill.name && shared.has(name)),
    degree: degree.get(skill.id) ?? 0,
    description: skill.description,
    dir: `${SKILL_PREFIX}${skill.category}`,
    folder: `${SKILL_PREFIX}${skill.category}`,
    id: skill.id,
    kind: 'skill',
    sharedWith: (shared.get(skill.name) ?? []).filter(id => id !== skill.id).map(id => id.slice(SKILL_PREFIX.length)),
    tags: skill.tags,
    title: skill.name,
    unresolved: {
      links: toNotes[index]!.unresolvedLinks,
      paths: toNotes[index]!.unresolvedPaths,
      related: related.dangling.get(skill.id) ?? []
    }
  }))

  const noteNodes =
    mode === 'both'
      ? vault.nodes.map(node => (degree.has(node.id) ? { ...node, degree: node.degree + degree.get(node.id)! } : node))
      : []

  return { edges, nodes: [...noteNodes, ...skillNodes] }
}

/** Distinct hues, far enough apart to tell neighbouring categories apart. */
const SKILL_HUES = [205, 25, 135, 285, 50, 340, 170, 250, 0, 90, 315, 225]

/** FNV-1a. */
function hash(value: string): number {
  let out = 2166136261

  for (let i = 0; i < value.length; i++) {
    out = Math.imul(out ^ value.charCodeAt(i), 16777619)
  }

  return out >>> 0
}

/**
 * One palette hue per category folder, from its name alone, so a category keeps its colour when others come and go.
 * Two categories may share a hue.
 */
export function skillHues(folders: readonly string[]): Map<string, number> {
  const categories = folders.filter(folder => folder.startsWith(SKILL_PREFIX))

  return new Map(categories.map(folder => [folder, SKILL_HUES[hash(folder) % SKILL_HUES.length]!]))
}
