import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GraphView, type GraphViewProps } from './graph-view'
import { buildGraph, indexNote } from './model'

// A file of its own: d3's frame timer is module state, and these tests need the simulation to run to its end.
beforeEach(() => {
  vi.useFakeTimers()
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
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const full = buildGraph([indexNote('A/a1.md', '[[a2]]'), indexNote('A/a2.md', '[[b1]]'), indexNote('B/b1.md', '')])

const props = (graph = full, over: Partial<GraphViewProps> = {}): GraphViewProps => ({
  cluster: 'folder',
  graph,
  hiddenFolders: new Set(),
  labels: 'auto',
  legendFolders: ['A', 'B'],
  onClearHidden: () => undefined,
  onHidePath: () => ({ coveredBy: null }),
  onOpen: () => undefined,
  onPositions: () => undefined,
  onShowPath: () => undefined,
  onToggleFolder: () => undefined,
  onTogglePin: () => undefined,
  openRels: new Set(),
  pinned: new Set(),
  positions: {},
  search: '',
  selected: null,
  touched: {},
  ...over
})

describe('GraphView pins', () => {
  const id = full.nodes[0]!.id
  const settle = () => act(() => vi.advanceTimersByTimeAsync(10_000))

  it('keeps a pinned node where its spot says across a remount', async () => {
    const onPins = vi.fn()
    const over = { onPins, pinned: new Set([id]), pinPositions: { [id]: [123, -45] as [number, number] } }
    const first = render(<GraphView {...props(full, over)} />)

    await settle()
    first.unmount()
    render(<GraphView {...props(full, over)} />)
    await settle()

    expect(onPins).toHaveBeenLastCalledWith({ [id]: [123, -45] })
  })

  it('reports a newly pinned spot, and does not freeze a node with none at its seed', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99)

    const onPins = vi.fn()
    const view = render(<GraphView {...props(full, { onPins })} />)

    await settle()
    view.rerender(<GraphView {...props(full, { onPins, pinned: new Set([id]) })} />)

    const spot = onPins.mock.lastCall![0][id] as [number, number]

    view.unmount()
    onPins.mockClear()
    // Pinned elsewhere, no spot here: it settles with the rest, then is held.
    render(<GraphView {...props(full, { onPins, pinned: new Set([id]) })} />)
    expect(onPins).not.toHaveBeenCalled()
    await settle()
    expect(Math.hypot(...(onPins.mock.lastCall![0][id] as [number, number]))).toBeLessThan(300)
    expect(spot).toHaveLength(2)
  })
})
