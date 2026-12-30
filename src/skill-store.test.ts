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

  it('indexes a skill response, and never a memory one', async () => {
    const rows = [{ category: 'r', name: 'a', path: '/h/r/a' }]
    const answering = (kind: string): SkillCatalog => ({
      detail: async () => ({ content: skill('a'), kind, ok: true }),
      list: async () => rows
    })

    expect(await loadFromHermes(answering('memory'))).toEqual({ collisions: [], docs: [], failed: 1, warnings: [] })
    expect((await loadFromHermes(answering('skill'))).docs).toHaveLength(1)
  })

  it('never requests a memory id', async () => {
    const catalog = catalogOf({}, [{ category: '', name: 'memory:user:0', path: '' }])

    expect(await loadFromHermes(catalog)).toEqual({ collisions: [], docs: [], failed: 1, warnings: [] })
    expect(catalog.detail).not.toHaveBeenCalled()
  })
})

describe('source identity', () => {
  const rows = [
    { category: 'research', name: 'local', path: 'C:\\h\\skills\\research\\a' },
    { category: 'research', name: 'mounted', path: 'D:\\ext\\research\\a' }
  ]

  it('does not take another skill\'s document for an external one with the same qualified path', async () => {
    const catalog = catalogOf({ 'research/a': skill('local') }, rows)
    const { collisions, docs, failed } = await loadFromHermes(catalog)

    expect(docs.map(doc => doc.text)).toEqual([skill('local')])
    expect(collisions).toEqual(['research/a'])
    expect(failed).toBe(0)
    expect(catalog.detail).toHaveBeenCalledWith('mounted')
  })

  it('takes the external one by its name when the qualified path answers with the local one', async () => {
    const catalog = catalogOf({ 'research/a': skill('local'), mounted: skill('mounted') }, rows)

    expect((await loadFromHermes(catalog)).docs.map(doc => doc.text)).toEqual([skill('local'), skill('mounted')])
  })

  it('reports two listed skills that one lookup answers, keeping the first listed', async () => {
    const same = rows.map(row => ({ ...row, name: 'a' }))
    const { collisions, docs } = await loadFromHermes(catalogOf({ 'research/a': skill('a') }, same))

    expect(docs).toHaveLength(1)
    expect(collisions).toEqual(['research/a'])
  })

  it('rejects a response that says it is for another id', async () => {
    const catalog: SkillCatalog = {
      detail: async () => ({ content: skill('a'), id: 'other', ok: true }),
      list: async () => [{ category: 'r', name: 'a', path: '/h/r/a' }]
    }

    expect(await loadFromHermes(catalog)).toMatchObject({ docs: [], failed: 1 })
  })

  it('accepts a skill upstream lists by its path because its name is taken', async () => {
    const catalog = catalogOf({ 'r/a': skill('dup') }, [{ category: 'r', name: 'r/a', path: '/h/r/a' }])

    expect((await loadFromHermes(catalog)).docs).toHaveLength(1)
  })

  it('reports documents that collapse onto one id with different text', async () => {
    const disk = new FakeDisk('C:\\skills', { 'c/x/SKILL.md': `${skill('z')}one`, 'c/y/SKILL.md': `${skill('z')}two` })
    const prefs = new PrefsStore(null)
    const store = new SkillStore(disk.bridge, prefs, null)

    prefs.set({ skillsRoot: disk.root })
    await store.load()
    expect(store.get()).toMatchObject({ collisions: ['skill:c/z'], status: 'ready' })
    expect(store.get().skills).toHaveLength(1)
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

describe('incomplete scans', () => {
  it('warns about a folder it cannot read instead of leaving it out silently', async () => {
    const disk = new FakeDisk('C:\\skills', { 'ok/a/SKILL.md': skill('a'), 'denied/b/SKILL.md': skill('b') })
    const bridge = {
      ...disk.bridge,
      readDir: async (dir: string) => (dir.endsWith('denied') ? { entries: [], error: NO_ACCESS } : disk.bridge.readDir(dir))
    }
    const { docs, warnings } = await loadFromFolder(bridge, disk.root)

    expect(docs.map(doc => doc.dir)).toEqual(['a'])
    expect(warnings).toEqual([{ kind: 'unreadable', path: 'denied' }])
  })

  it('lists no more than eight folders at once', async () => {
    const disk = new FakeDisk(
      'C:\\skills',
      Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`c${i}/a/SKILL.md`, skill(`s${i}`)]))
    )
    let active = 0
    let peak = 0
    const bridge = {
      ...disk.bridge,
      readDir: async (dir: string) => {
        peak = Math.max(peak, ++active)
        await new Promise(resolve => setTimeout(resolve, 0))
        active--

        return disk.bridge.readDir(dir)
      }
    }

    expect((await loadFromFolder(bridge, disk.root)).docs).toHaveLength(40)
    expect(peak).toBe(8)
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

  /** A catalog whose detail calls wait to be answered; each answer is tagged with the list call it belongs to. */
  const deferredCatalog = (count: number) => {
    const waiting: (() => void)[] = []
    const seen = { calls: 0, lists: 0, peak: 0 }
    const catalog: SkillCatalog = {
      detail: id =>
        new Promise(resolve => {
          const pass = seen.lists

          seen.calls++
          waiting.push(() => resolve({ content: `---\nname: ${id.split('/')[1]}\ndescription: pass ${pass}\n---\n`, ok: true }))
          seen.peak = Math.max(seen.peak, waiting.length)
        }),
      list: async () => {
        seen.lists++

        return Array.from({ length: count }, (_, i) => ({ category: 'c', name: `s${i}`, path: `/h/c/s${i}` }))
      }
    }
    const tick = () => new Promise(resolve => setTimeout(resolve, 0))
    const drain = async () => {
      for (await tick(); waiting.length; await tick()) {
        waiting.shift()!()
      }
    }

    return { catalog, drain, seen, tick }
  }

  it('supersedes a running load on reload: two per live load, one full pass, only the last publishes', async () => {
    const { catalog, drain, seen, tick } = deferredCatalog(172)
    const store = new SkillStore(new FakeDisk('C:\\skills').bridge, prefsOf(), catalog)
    const published: string[] = []

    store.subscribe(() => void (store.get().status === 'ready' && published.push(store.get().skills[0]!.description)))

    const first = store.load()

    await tick()

    const loads = [first, store.load(true), store.load(true)]

    await drain()
    await Promise.all(loads)

    // The first load's two calls cannot be recalled; the live one adds its own two.
    expect(seen.peak).toBe(4)
    expect(seen.calls).toBe(2 + 172)
    expect(published).toEqual(['pass 3'])
    expect(store.get().skills).toHaveLength(172)
  })

  it('stops the backend queue when a skills folder replaces it', async () => {
    const { catalog, drain, seen, tick } = deferredCatalog(10)
    const disk = new FakeDisk('C:\\skills', { 'c/z/SKILL.md': skill('z') })
    const prefs = prefsOf()
    const store = new SkillStore(disk.bridge, prefs, catalog)
    const first = store.load()

    await tick()
    prefs.set({ skillsRoot: disk.root })
    await store.load()
    await drain()
    await first

    expect(seen.calls).toBe(2)
    expect(store.get().skills.map(item => item.id)).toEqual(['skill:c/z'])
  })

  it('sends nothing more after cancel, and reads again on the next load', async () => {
    const { catalog, drain, seen, tick } = deferredCatalog(10)
    const store = new SkillStore(new FakeDisk('C:\\skills').bridge, prefsOf(), catalog)
    const first = store.load()

    await tick()
    store.cancel()
    await drain()
    await first

    expect(seen.calls).toBe(2)
    expect(store.get()).toMatchObject({ skills: [], status: 'idle' })

    const second = store.load()

    await drain()
    await second
    expect(seen.calls).toBe(12)
    expect(store.get().skills).toHaveLength(10)

    // A finished load is kept: cancelling costs no re-read.
    store.cancel()
    await store.load()
    expect(seen.calls).toBe(12)
    expect(store.get().status).toBe('ready')
  })

  it('publishes a reload while a call of the load it replaced is still hung', async () => {
    let hang = true
    const catalog: SkillCatalog = {
      detail: () => (hang ? new Promise(() => undefined) : Promise.resolve({ content: skill('a'), ok: true })),
      list: async () => [{ category: 'r', name: 'a', path: '/h/r/a' }]
    }
    const store = new SkillStore(new FakeDisk('C:\\skills').bridge, prefsOf(), catalog)

    void store.load()
    await new Promise(resolve => setTimeout(resolve, 0))
    hang = false
    await store.load(true)

    expect(store.get()).toMatchObject({ status: 'ready' })
    expect(store.get().skills).toHaveLength(1)
  })

  it('drops the backend graph when a reload fails, and tries again on the next load', async () => {
    const catalog = catalogOf({ 'r/a': skill('a') }, [{ category: 'r', name: 'a', path: '/h/r/a' }])
    const store = new SkillStore(new FakeDisk('C:\\skills').bridge, prefsOf(), catalog)

    await store.load()
    catalog.list.mockRejectedValueOnce(new Error('offline'))
    await store.load(true)
    expect(store.get()).toMatchObject({ error: 'offline', skills: [], status: 'error' })

    await store.load()
    expect(catalog.list).toHaveBeenCalledTimes(3)
    expect(store.get()).toMatchObject({ status: 'ready' })
    expect(store.get().skills).toHaveLength(1)
  })

  it('keeps a granted folder graph when access to that folder is lost', async () => {
    const disk = new FakeDisk('C:\\skills', { 'c/z/SKILL.md': skill('z') })
    const prefs = prefsOf()
    const bridge = { ...disk.bridge }
    const store = new SkillStore(bridge, prefs, null)

    prefs.set({ skillsRoot: disk.root })
    await store.load()
    bridge.readDir = async () => ({ entries: [], error: NO_ACCESS })
    await store.load(true)

    expect(store.get()).toMatchObject({ error: NO_ACCESS, status: 'error' })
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
