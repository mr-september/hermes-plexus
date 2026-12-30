import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeDisk } from '../test/fake-disk'
import { PrefsStore } from './prefs'
import { SkillStore } from './skill-store'
import { VaultStore } from './store'
import { VaultWorkspace } from './workspace'

/** The focus ids handed to the graph, which paints them on a canvas the DOM cannot inspect. */
const selections = vi.hoisted((): (null | string)[] => [])
const graphProps = vi.hoisted((): Record<string, any>[] => [])

vi.mock('./graph-view', async importOriginal => {
  const actual = await importOriginal<typeof import('./graph-view')>()

  return {
    ...actual,
    GraphView: (props: Parameters<typeof actual.GraphView>[0]) => {
      selections.push(props.selected)
      graphProps.push(props)

      return <actual.GraphView {...props} />
    }
  }
})

const storage = () => {
  const data = new Map<string, unknown>()

  return {
    get: <T,>(key: string, fallback: T): T => (data.has(key) ? (data.get(key) as T) : fallback),
    remove: (key: string) => void data.delete(key),
    set: (key: string, value: unknown) => void data.set(key, value)
  }
}

let disk: FakeDisk
let prefs: PrefsStore
let store: VaultStore

beforeEach(() => {
  disk = new FakeDisk('C:\\v', {
    'Alpha.md': 'alpha links [[Beta]]',
    'Concepts/Beta.md': 'beta',
    'archive/Old.md': 'old'
  })
  prefs = new PrefsStore(storage())
  prefs.useVault('C:\\v')
  store = new VaultStore(disk.bridge, prefs, (key, ...args) => `${key}:${args.join('|')}`)

  vi.stubGlobal(
    'ResizeObserver',
    class {
      disconnect() {}
      observe() {}
      unobserve() {}
    }
  )
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    new Proxy({}, { get: () => () => undefined, set: () => true }) as unknown as CanvasRenderingContext2D
  )
  store.start()
})

afterEach(async () => {
  cleanup()
  await store.dispose()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const mount = () => render(<VaultWorkspace fs={disk.bridge} prefs={prefs} store={store} />)

describe('VaultWorkspace', () => {
  it('shows the tree and the graph stats, skipping archived notes', async () => {
    mount()

    await screen.findByText('Alpha')
    expect(screen.getAllByText('Concepts').length).toBeGreaterThan(0)
    await screen.findByText('2 notes · 1 links')
    expect(screen.queryByText('Old')).toBeNull()
  })

  it('opens a note into the pane when it is picked in the tree, and saves edits made in the editor', async () => {
    mount()
    fireEvent.click(await screen.findByText('Alpha'))

    await screen.findByRole('tablist')
    await waitFor(() => expect(store.get().tabs[0]?.status).toBe('ready'))

    store.edit('Alpha.md', 'edited')
    await store.save('Alpha.md')

    await screen.findByText('Saved')
    expect(disk.text('Alpha.md')).toBe('edited')
  })

  it('shows the conflict banner and lets the user overwrite', async () => {
    mount()
    fireEvent.click(await screen.findByText('Alpha'))
    await waitFor(() => expect(store.get().tabs[0]?.status).toBe('ready'))

    store.edit('Alpha.md', 'mine')
    disk.files.set(disk.abs('Alpha.md'), 'theirs')
    await store.save('Alpha.md')

    await screen.findByText('Changed on disk since it was opened')
    fireEvent.click(screen.getByText('Overwrite'))
    await waitFor(() => expect(disk.text('Alpha.md')).toBe('mine'))
  })

  it('keeps web images off until one click on the preview placeholder turns them on', async () => {
    mount()
    await screen.findByText('Alpha')
    disk.files.set(disk.abs('Web.md'), 'a ![pic](https://img.example/p.png)')
    await store.scan('full')

    fireEvent.click(await screen.findByText('Web'))
    await waitFor(() => expect(store.get().tabs[0]?.status).toBe('ready'))
    fireEvent.click(screen.getByText('Preview'))

    expect(prefs.get().remoteImages).toBe(false)
    expect(screen.queryByRole('img')).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: 'Load remote images' }))

    expect(prefs.get().remoteImages).toBe(true)
    expect(((await screen.findByRole('img')) as HTMLImageElement).src).toBe('https://img.example/p.png')
  })

  it('offers to choose the folder again when the vault grant is gone', async () => {
    const pick = vi.fn(async () => null)

    disk.bridge.readDir = async () => ({ entries: [], error: 'no-access' })
    disk.bridge.pickFolder = pick
    prefs.set({ showHidden: true })
    mount()

    await screen.findByText('Hermes no longer has access to this vault folder. Choose it again to grant access.')
    // A calm, self-contained state: the last vault is named, and no graph controls are drawn over it.
    expect(screen.getByText('Last vault: C:\\v')).toBeTruthy()
    expect(screen.getByText('Choose the same folder to keep your open tabs, pins and layout.')).toBeTruthy()
    expect(screen.queryByRole('searchbox')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Choose vault folder…' })[0]!)
    expect(pick).toHaveBeenCalled()
  })

  it('keeps recovery controls beside the no-notes message, so stale hidden entries can still be cleared', async () => {
    await store.dispose()
    disk = new FakeDisk('C:\\v', {})
    store = new VaultStore(disk.bridge, prefs, (key, ...args) => `${key}:${args.join('|')}`)
    store.start()
    await waitFor(() => expect(store.get().status.loading).toBe(false))
    store.hideInGraph('Gone')
    store.hideInGraph('Old/Deep')
    mount()

    await screen.findByText('No notes found in this folder.')
    fireEvent.click(screen.getByRole('button', { name: 'Show Gone' }))
    expect(store.get().vault.hiddenInGraph).toEqual(['Old/Deep'])
    fireEvent.click(await screen.findByRole('button', { name: 'Show Old/Deep' }))
    expect(store.get().vault.hiddenInGraph).toEqual([])
    expect(screen.queryByRole('group', { name: 'Hidden' })).toBeNull()
    expect(document.activeElement).toBe(screen.getByText('No notes found in this folder.').parentElement)
  })

  it('offers the folders this plugin is already granted, other than the lost vault, and switches to one on a click', async () => {
    disk.bridge.readDir = async () => ({ entries: [], error: 'no-access' })
    disk.bridge.grantedFolders = async () => ['C:\\v', 'C:\\Other']
    prefs.set({ showHidden: true })
    mount()

    fireEvent.click(await screen.findByRole('button', { name: 'C:\\Other' }))
    expect(screen.queryByRole('button', { name: 'C:\\v' })).toBeNull()
    expect(prefs.get().vaultRoot).toBe('C:\\Other')
  })

  it('switches the graph layout and cycles the labels from the graph toolbar, without opening settings', async () => {
    mount()
    await screen.findByText('Alpha')

    const layout = screen.getByRole('radiogroup', { name: 'Graph layout' })

    expect(within(layout).getByRole('radio', { name: 'Folders' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(layout).getByRole('radio', { name: 'Nested' }))
    expect(prefs.get().cluster).toBe('nested')
    expect(within(layout).getByRole('radio', { name: 'Nested' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(layout).getByRole('radio', { name: 'Free' }))
    expect(prefs.get().cluster).toBe('none')

    const edges = () => screen.getByRole('button', { name: /^Edges:/ })

    expect(prefs.get().edges).toBe(true)
    fireEvent.click(edges())
    expect(prefs.get().edges).toBe(false)
    expect(edges().getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(edges())
    expect(prefs.get().edges).toBe(true)

    const labels = () => screen.getByRole('button', { name: /^Note labels:/ })

    expect(labels().getAttribute('aria-label')).toContain('When zoomed in')
    fireEvent.click(labels())
    expect(prefs.get().labels).toBe('always')
    fireEvent.click(labels())
    expect(prefs.get().labels).toBe('never')
    fireEvent.click(labels())
    expect(prefs.get().labels).toBe('auto')
  })

  it('collapses the note pane to nothing and back via the keyboard-operable divider', async () => {
    mount()
    fireEvent.click(await screen.findByText('Alpha'))

    const divider = await screen.findByRole('separator')

    prefs.set({ noteFrac: 0.04 })
    await waitFor(() => expect(divider.getAttribute('aria-valuenow')).toBe('4'))
    fireEvent.keyDown(divider, { key: 'ArrowRight' })
    expect(prefs.get().noteFrac).toBe(0)

    fireEvent.keyDown(divider, { key: 'ArrowLeft' })
    expect(prefs.get().noteFrac).toBeGreaterThan(0)
  })

  it('copies a vault-relative path, or an Obsidian link, from the row context menu', async () => {
    const copied = vi.fn(async () => true)

    render(<VaultWorkspace copyText={copied} fs={disk.bridge} prefs={prefs} store={store} />)
    await screen.findByText('Alpha')

    fireEvent.contextMenu(screen.getByText('Alpha'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }))
    expect(copied).toHaveBeenCalledWith('Alpha.md')
    expect(await screen.findByText('Path copied: Alpha.md')).toBeTruthy()

    fireEvent.contextMenu(screen.getByText('Alpha'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy Obsidian link' }))
    expect(copied).toHaveBeenLastCalledWith('obsidian://open?vault=v&file=Alpha')
  })

  it('copies a folder path with a trailing slash', async () => {
    const copied = vi.fn(async () => true)

    render(<VaultWorkspace copyText={copied} fs={disk.bridge} prefs={prefs} store={store} />)
    const tree = await screen.findByRole('tree')

    fireEvent.contextMenu(within(tree).getByText('Concepts'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }))
    expect(copied).toHaveBeenCalledWith('Concepts/')
  })

  it('reports a copy failure when the clipboard door is missing', async () => {
    mount()
    await screen.findByText('Alpha')

    fireEvent.contextMenu(screen.getByText('Alpha'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }))
    expect(await screen.findByText('Copy failed — the clipboard is unavailable.')).toBeTruthy()
  })

  it('renames through the tree and the open tab follows', async () => {
    mount()
    fireEvent.click(await screen.findByText('Alpha'))
    await waitFor(() => expect(store.get().tabs[0]?.status).toBe('ready'))

    expect((await store.rename('Alpha.md', 'Omega')).ok).toBe(true)

    // Once in the tree, once on the tab.
    await waitFor(() => expect(screen.getAllByText('Omega')).toHaveLength(2))
    expect(store.get().active).toBe('Omega.md')
  })
})

describe('VaultWorkspace skills views', () => {
  const list = vi.fn(async () => [{ category: 'research', name: 'scan', path: 'C:\\h\\research\\scan' }])
  const skillStore = () =>
    new SkillStore(disk.bridge, prefs, {
      detail: async () => ({ content: '---\nname: scan\ndescription: Scans\n---\nSee [[Alpha]] and [[Nope]]', ok: true }),
      list
    })

  it('reads no skills in the notes view, then switches to skills and combined', async () => {
    list.mockClear()
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skillStore()} store={store} />)
    await screen.findByText('2 notes · 1 links')
    expect(list).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('radio', { name: 'Skills' }))
    await screen.findByText('1 skills · 0 notes · 0 links · 1 unresolved refs')
    expect(screen.getByRole('button', { name: 'research' })).toBeTruthy()

    fireEvent.click(screen.getByRole('radio', { name: 'Both' }))
    await screen.findByText('1 skills · 2 notes · 2 links · 1 unresolved refs')

    fireEvent.click(screen.getByRole('radio', { name: 'Notes' }))
    await screen.findByText('2 notes · 1 links')
    expect(screen.queryByRole('button', { name: 'research' })).toBeNull()
  })

  it('shows a load error without also saying that no skills were found', async () => {
    const skills = new SkillStore(disk.bridge, prefs, {
      detail: async () => ({ ok: false }),
      list: async () => Promise.reject(new Error('offline'))
    })

    prefs.set({ view: 'skills' })
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skills} store={store} />)
    await screen.findByText(/offline/)
    expect(screen.queryByText('No skills found.')).toBeNull()
  })

  it('says there are no skills in the combined view', async () => {
    const skills = new SkillStore(disk.bridge, prefs, { detail: async () => ({ ok: false }), list: async () => [] })

    prefs.set({ view: 'both' })
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skills} store={store} />)
    expect(await screen.findByText('No skills found.')).toBeTruthy()
  })

  it('offers to show unlinked skills when turning them off has emptied the view', async () => {
    prefs.set({ showSkillOrphans: false, view: 'skills' })
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skillStore()} store={store} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Show unlinked' }))
    expect(prefs.get().showSkillOrphans).toBe(true)
    expect(await screen.findByText(/^1 skills/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show unlinked skills' })).toBeTruthy()
  })

  it('drops the notice about a skill once the skills are read again', async () => {
    prefs.set({ view: 'skills' })
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skillStore()} store={store} />)
    await screen.findByText(/^1 skills/)
    act(() => graphProps.at(-1)!.onOpen('skill:research/scan'))
    expect(store.get().notice?.text).toContain('scan (research)')

    fireEvent.click(screen.getByRole('button', { name: 'Reload skills' }))
    await waitFor(() => expect(store.get().notice).toBeNull())
  })

  it('seeds a skills layout from the one it had before the view was switched', async () => {
    prefs.set({ view: 'skills' })
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skillStore()} store={store} />)
    await screen.findByText(/^1 skills/)
    act(() => graphProps.at(-1)!.onPositions('folder', { 'skill:research/scan': [11, 12] }))

    fireEvent.click(screen.getByRole('radio', { name: 'Notes' }))
    await screen.findByText('2 notes · 1 links')
    fireEvent.click(screen.getByRole('radio', { name: 'Skills' }))
    await screen.findByText(/^1 skills/)

    expect(graphProps.at(-1)!.positions['skill:research/scan']).toEqual([11, 12])
    expect(store.get().vault.positions['skill:research/scan']).toBeUndefined()
  })

  it('clears only the hidden entries the view lists', async () => {
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skillStore()} store={store} />)
    await screen.findByText('2 notes · 1 links')
    store.hideInGraph('Concepts')
    store.hideInGraph('skill:research')
    store.hideInGraph('skill:other/deep')
    fireEvent.click(screen.getByRole('radio', { name: 'Skills' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Show all' }))
    expect(store.get().vault.hiddenInGraph).toEqual(['Concepts'])
  })

  it('holds a skill pinned in the skills view at the same spot after switching away and back', async () => {
    prefs.set({ view: 'skills' })
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skillStore()} store={store} />)
    await screen.findByText(/^1 skills/)
    store.togglePin('skill:research/scan')

    await waitFor(() => expect(store.get().vault.pinPositions['skills:folder']?.['skill:research/scan']).toBeDefined())

    const spot = store.get().vault.pinPositions['skills:folder']!['skill:research/scan']

    fireEvent.click(screen.getByRole('radio', { name: 'Notes' }))
    await screen.findByText('2 notes · 1 links')
    fireEvent.click(screen.getByRole('radio', { name: 'Skills' }))
    await screen.findByText(/^1 skills/)

    expect(graphProps.at(-1)!.pinPositions['skill:research/scan']).toEqual(spot)
  })

  it('does not focus the graph on an open note that the view does not draw', async () => {
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skillStore()} store={store} />)
    fireEvent.click(await screen.findByText('Alpha'))
    await waitFor(() => expect(selections.at(-1)).toBe('Alpha.md'))

    fireEvent.click(screen.getByRole('radio', { name: 'Skills' }))
    await screen.findByText('1 skills · 0 notes · 0 links · 1 unresolved refs')
    expect(selections.at(-1)).toBeNull()
    expect(store.get().active).toBe('Alpha.md')

    fireEvent.click(screen.getByRole('radio', { name: 'Both' }))
    await screen.findByText('1 skills · 2 notes · 2 links · 1 unresolved refs')
    expect(selections.at(-1)).toBe('Alpha.md')

    // Its folder (the root) hidden from the combined view: the note stays open, the graph stops focusing it.
    store.hideInGraph('')
    await screen.findByText('1 skills · 1 notes · 0 links · 1 unresolved refs')
    expect(selections.at(-1)).toBeNull()
    expect(store.get().active).toBe('Alpha.md')
  })

  it.each(['switching to notes', 'closing the tab'])('stops reading skills after %s', async leave => {
    const waiting: (() => void)[] = []
    const detail = vi.fn(
      () => new Promise<{ ok: boolean }>(resolve => void waiting.push(() => resolve({ ok: false })))
    )
    const skills = new SkillStore(disk.bridge, prefs, {
      detail,
      list: async () => Array.from({ length: 6 }, (_, i) => ({ category: 'c', name: `s${i}`, path: '' }))
    })

    prefs.set({ view: 'skills' })
    const { unmount } = render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={skills} store={store} />)

    await waitFor(() => expect(detail).toHaveBeenCalledTimes(2))

    if (leave === 'closing the tab') {
      unmount()
    } else {
      fireEvent.click(await screen.findByRole('radio', { name: 'Notes' }))
    }

    waiting.forEach(answer => answer())
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(detail).toHaveBeenCalledTimes(2)
    expect(skills.get().status).toBe('idle')
  })

  it('says the scan was incomplete beside a skill whose related skill is in the unreadable folder', async () => {
    const skillsDisk = new FakeDisk('C:\\skills', {
      'ok/a/SKILL.md': '---\nname: a\nrelated_skills: [b]\n---\n',
      'denied/b/SKILL.md': '---\nname: b\n---\n'
    })
    const bridge = {
      ...skillsDisk.bridge,
      readDir: async (dir: string) =>
        dir.endsWith('denied') ? { entries: [], error: 'EACCES' } : skillsDisk.bridge.readDir(dir)
    }

    prefs.set({ skillsRoot: skillsDisk.root, view: 'skills' })
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={new SkillStore(bridge, prefs, null)} store={store} />)

    expect((await screen.findByRole('alert')).textContent).toMatch(/unreadable or the scan was truncated.*denied \(unreadable\)/)
  })

  it('says why skills are missing and keeps the view switch reachable', async () => {
    prefs.set({ view: 'skills' })
    render(<VaultWorkspace fs={disk.bridge} prefs={prefs} skills={new SkillStore(disk.bridge, prefs, null)} store={store} />)

    await screen.findByText(/cannot list skills/)
    expect(screen.getByRole('radio', { name: 'Notes' })).toBeTruthy()
  })
})
