import { describe, expect, it, vi } from 'vitest'

import { FakeDisk } from '../test/fake-disk'
import { NO_ACCESS } from './files'
import { PrefsStore } from './prefs'
import { loadFromFolder, loadFromHermes, type SkillCatalog, SkillStore } from './skill-store'

const skill = (name: string): string => `---\nname: ${name}\n---\n`

const catalogOf = (details: Record<string, string>, rows: { category: string; name: string; path: string }[]) => {
  const detail = vi.fn(async (id: string) =>
    id in details ? { content: details[id], ok: true } : { message: 'not found', ok: false }
  )

  return { detail, list: vi.fn(async () => rows) } satisfies SkillCatalog
}

describe('loadFromHermes', () => {
  it('asks by category/folder first, falls back to the name, skips archives and counts failures', async () => {
    const catalog = catalogOf({ 'research/a': skill('a'), b: skill('b') }, [
      { category: 'research', name: 'a', path: 'C:\\h\\skills\\research\\a' },
      { category: 'mcp', name: 'b', path: 'D:\\external\\b' },
      { category: 'x', name: 'gone', path: 'C:\\h\\skills\\x\\gone' },
      { category: 'x', name: 'old', path: 'C:\\h\\skills\\.archive\\old' }
    ])
    const { docs, failed } = await loadFromHermes(catalog)

    expect(docs.map(doc => [doc.category, doc.dir])).toEqual([
      ['research', 'a'],
      ['mcp', 'b']
    ])
    expect(failed).toBe(1)
    expect(catalog.detail).not.toHaveBeenCalledWith('old')
    expect(catalog.detail).not.toHaveBeenCalledWith('.archive/old')
  })
})

describe('loadFromFolder', () => {
  it('reads every SKILL.md, taking the category from the top folder', async () => {
    const disk = new FakeDisk('C:\\skills', {
      'research/a/SKILL.md': skill('a'),
      'research/a/references/notes.md': 'not a skill',
      'mlops/training/deep/SKILL.md': skill('deep'),
      'flat/SKILL.md': skill('flat'),
      '.archive/old/SKILL.md': skill('old'),
      'research/node_modules/pkg/SKILL.md': skill('pkg')
    })
    const { docs, failed } = await loadFromFolder(disk.bridge, disk.root)

    expect(docs.map(doc => `${doc.category}|${doc.dir}`).sort()).toEqual(['mlops|deep', 'research|a', '|flat'].sort())
    expect(failed).toBe(0)
  })
})

describe('SkillStore', () => {
  const prefsOf = () => new PrefsStore(null)

  it('loads once on demand, again when forced, and from the chosen folder when one is set', async () => {
    const disk = new FakeDisk('C:\\skills', { 'c/z/SKILL.md': skill('z') })
    const catalog = catalogOf({ 'r/a': skill('a') }, [{ category: 'r', name: 'a', path: '/h/r/a' }])
    const prefs = prefsOf()
    const store = new SkillStore(disk.bridge, prefs, catalog)

    expect(store.get().status).toBe('idle')
    await store.load()
    await store.load()
    expect(catalog.list).toHaveBeenCalledTimes(1)
    expect(store.get().skills.map(item => item.id)).toEqual(['skill:r/a'])

    await store.load(true)
    expect(catalog.list).toHaveBeenCalledTimes(2)

    prefs.set({ skillsRoot: disk.root })
    await store.load()
    expect(store.get().skills.map(item => item.id)).toEqual(['skill:c/z'])
  })

  it('reports a missing SDK door and a folder without access', async () => {
    const disk = new FakeDisk('C:\\skills')
    const prefs = prefsOf()
    const store = new SkillStore({ ...disk.bridge, readDir: async () => ({ entries: [], error: NO_ACCESS }) }, prefs, null)

    await store.load()
    expect(store.get()).toMatchObject({ error: 'unavailable', status: 'error' })

    prefs.set({ skillsRoot: disk.root })
    await store.load()
    expect(store.get()).toMatchObject({ error: NO_ACCESS, status: 'error' })
  })
})
