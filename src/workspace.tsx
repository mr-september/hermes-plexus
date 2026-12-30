import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { Codicon, usePluginI18n } from '@hermes/plugin-sdk'

import { NO_ACCESS, type VaultFs } from './files'
import { FileTree } from './file-tree'
import { GraphView, skillSummary } from './graph-view'
import { HiddenControls } from './hidden-controls'
import { PLUGIN_ID } from './i18n'
import { isHiddenDir } from './hidden'
import { assetResolver, backlinksOf, clampSplit, filterGraph, linkResolver, noteTitle } from './model'
import { NotePane } from './note-pane'
import type { ClusterMode, LabelMode, PinSpot, PrefsStore } from './prefs'
import type { PreviewContext } from './preview'
import type { SkillStore } from './skill-store'
import { buildViewGraph, type GraphViewMode, SKILL_PREFIX } from './skills'
import type { VaultStore } from './store'
import { chooseVaultFolder } from './vault-fs'

/** Above this many notes a focus rescan lists folders only, instead of re-reading every note. */
const FULL_RESCAN_LIMIT = 1500

const STEP = 0.05

export interface WorkspaceProps {
  /** Clipboard door (`ctx.os.writeClipboard`); the copy actions fall back to a failure notice without it. */
  copyText?: (text: string) => Promise<boolean>
  fs: VaultFs
  prefs: PrefsStore
  /** Without it the graph shows vault notes only. */
  skills?: SkillStore
  store: VaultStore
}

const LAYOUTS: { label: string; mode: ClusterMode; title: string }[] = [
  { label: 'graph.layoutFree', mode: 'none', title: 'graph.clusterNone' },
  { label: 'graph.layoutFolders', mode: 'folder', title: 'graph.clusterFolder' },
  { label: 'graph.layoutNested', mode: 'nested', title: 'graph.clusterNested' }
]

const VIEWS: GraphViewMode[] = ['notes', 'skills', 'both']
const VIEW_LABELS: Record<GraphViewMode, string> = { both: 'graph.viewBoth', notes: 'graph.viewNotes', skills: 'graph.viewSkills' }
const NO_SKILLS = { collisions: [], error: undefined, failed: 0, skills: [], status: 'idle' as const, warnings: [] }
const noSubscription = () => () => undefined
const noSkills = () => NO_SKILLS

const LABEL_NEXT: Record<LabelMode, LabelMode> = { always: 'never', auto: 'always', never: 'auto' }
const LABEL_NAMES: Record<LabelMode, string> = { always: 'settings.labelsAlways', auto: 'settings.labelsAuto', never: 'settings.labelsNever' }

export function VaultWorkspace({ copyText, fs, prefs: prefsStore, skills, store }: WorkspaceProps) {
  const t = usePluginI18n(PLUGIN_ID)
  const state = useSyncExternalStore(store.subscribe, store.get)
  const prefs = useSyncExternalStore(prefsStore.subscribe, prefsStore.get)
  const areaRef = useRef<HTMLDivElement | null>(null)
  const [search, setSearch] = useState('')
  const [local, setLocal] = useState(false)
  const skillState = useSyncExternalStore(skills?.subscribe ?? noSubscription, skills?.get ?? noSkills)
  const view: GraphViewMode = skills ? prefs.view : 'notes'

  useEffect(() => {
    if (view === 'notes') {
      skills?.cancel()
    } else {
      void skills?.load()
    }
  }, [prefs.skillsRoot, skills, view])

  // Closing the tab stops a load nobody is waiting for.
  useEffect(() => () => skills?.cancel(), [skills])

  // Rescan after the window regains focus (edits made elsewhere): cheap at vault scale.
  useEffect(() => {
    const onFocus = () => void store.scan(store.get().notes.length < FULL_RESCAN_LIMIT ? 'full' : 'dirs')

    window.addEventListener('focus', onFocus)

    return () => window.removeEventListener('focus', onFocus)
  }, [store])

  // Flush unsaved edits when the window loses focus.
  useEffect(() => {
    const onBlur = () => void store.flushAll()

    window.addEventListener('blur', onBlur)

    return () => window.removeEventListener('blur', onBlur)
  }, [store])

  const { active, graph, notes, root, tabs, vault } = state

  // Each view lists only the hidden entries that can apply to it.
  const hiddenInGraph = useMemo(
    () =>
      new Set(
        vault.hiddenInGraph.filter(entry => view === 'both' || entry.startsWith(SKILL_PREFIX) === (view === 'skills'))
      ),
    [vault.hiddenInGraph, view]
  )
  const pinned = useMemo(() => new Set(vault.pinned), [vault.pinned])
  const expanded = useMemo(() => new Set(vault.expanded), [vault.expanded])
  const openRels = useMemo(() => new Set(tabs.map(tab => tab.rel)), [tabs])

  // In the notes view this is the vault graph itself, so nothing about that view changes.
  const viewGraph = useMemo(() => buildViewGraph(graph, skillState.skills, view, root), [graph, root, skillState.skills, view])
  const activeShown = useMemo(() => !!active && viewGraph.nodes.some(node => node.id === active), [active, viewGraph])

  const shown = useMemo(
    () =>
      filterGraph(viewGraph, {
        hiddenFolders: hiddenInGraph,
        local: local && active && activeShown ? { depth: 1, rel: active } : null,
        showOrphans: prefs.showOrphans,
        showSkillOrphans: prefs.showSkillOrphans
      }),
    [active, activeShown, hiddenInGraph, local, prefs.showOrphans, prefs.showSkillOrphans, viewGraph]
  )

  // Focus only what is drawn: an open note that is hidden or filtered out would otherwise dim the whole graph.
  const selected = useMemo(() => (shown.nodes.some(node => node.id === active) ? active : null), [active, shown])

  const legendFolders = useMemo(() => [...new Set(viewGraph.nodes.map(node => node.folder))].sort(), [viewGraph])

  // The skills view has its own unlinked-nodes switch, so hiding unlinked notes never empties it.
  const orphanPref = view === 'skills' ? 'showSkillOrphans' : 'showOrphans'

  const layout = `${view}:${prefs.cluster}`

  // The skills and combined layouts are not saved (they would overwrite the notes layout), only kept while the tab is
  // open so that switching back does not lay them out from scratch.
  const seeds = useRef(new Map<string, Record<string, PinSpot>>())
  const seedKey = `${root}|${layout}`
  const keepSeeds = (spots: Record<string, PinSpot>) => seeds.current.set(seedKey, { ...seeds.current.get(seedKey), ...spots })
  const kept = view === 'notes' ? undefined : seeds.current.get(seedKey)
  const notesModeMatches = vault.positionsMode === undefined || vault.positionsMode === prefs.cluster

  const viewPositions =
    view === 'notes'
      ? vault.positions
      : ({
          ...Object.fromEntries(
            notesModeMatches ? vault.pinned.flatMap(id => (vault.positions[id] ? [[id, vault.positions[id]]] : [])) : []
          ),
          ...kept
        } as Record<string, [number, number]>)

  const getTitles = useCallback(() => store.get().notes.map(note => noteTitle(note.rel)), [store])

  const resolveAsset = useMemo(() => assetResolver(state.assets.map(asset => asset.rel)), [state.assets])
  const resolveNote = useMemo(() => linkResolver(notes.map(note => note.rel)), [notes])

  const previewCtx = useMemo<PreviewContext>(
    () => ({
      imageUrl: rel => store.imageUrl(rel),
      noteText: rel => store.noteText(rel),
      onFollow: (raw, from) => void store.follow(raw, from),
      onLoadRemoteImages: () => prefsStore.set({ remoteImages: true }),
      remoteImages: prefs.remoteImages,
      resolveAsset: (target, from) => resolveAsset(target, from),
      resolveNote: target => resolveNote(target)
    }),
    [prefs.remoteImages, prefsStore, resolveAsset, resolveNote, store]
  )

  const warnings = state.status.warnings ?? []
  const warningKey = warnings.map(item => `${item.kind}:${item.path}`).join('|')
  const [dismissedWarnings, setDismissedWarnings] = useState('')

  // Folders the plugin already holds a grant for are offered as one-click choices whenever there is no usable vault.
  const [granted, setGranted] = useState<string[]>([])
  const needsVault = !root || state.status.error === NO_ACCESS

  useEffect(() => {
    if (!needsVault) {
      return
    }

    let live = true

    void fs.grantedFolders?.().then(
      list => live && setGranted(list.filter(path => path !== root)),
      () => undefined
    )

    return () => {
      live = false
    }
  }, [fs, needsVault, root])

  const grantedChoices = granted.length > 0 && (
    <div className="vc-granted">
      <div className="vc-dim">{t('empty.granted')}</div>
      {granted.slice(0, 5).map(path => (
        <button key={path} onClick={() => prefsStore.useVault(path)} title={path} type="button">
          {path}
        </button>
      ))}
    </div>
  )

  const pickVault = async () => {
    const picked = await chooseVaultFolder(fs)

    if (picked) {
      prefsStore.useVault(picked)
    }
  }

  // The notice for a skill is a snapshot of it, so it goes when the skills or the view change.
  const skillNotice = useRef<null | string>(null)

  useEffect(() => {
    if (skillNotice.current !== null && store.get().notice?.text === skillNotice.current) {
      store.dismissNotice()
    }

    skillNotice.current = null
  }, [skillState.skills, store, view])

  const openRel = useCallback(
    (rel: string) => {
      // A skill has no note pane: opening one says what it is and which of its references match nothing.
      if (rel.startsWith(SKILL_PREFIX)) {
        const node = viewGraph.nodes.find(item => item.id === rel)

        if (node) {
          skillNotice.current = skillSummary(node, t)
          store.notify('info', skillNotice.current)
        }

        return
      }

      store.open(rel)

      // Opening a note from a collapsed pane brings the pane back.
      if (prefsStore.get().noteFrac === 0) {
        prefsStore.set({ noteFrac: 0.5 })
      }
    },
    [prefsStore, store, t, viewGraph]
  )

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const area = areaRef.current

    if (!area) {
      return
    }

    event.currentTarget.setPointerCapture(event.pointerId)

    const rect = area.getBoundingClientRect()
    const move = (e: PointerEvent) => prefsStore.set({ noteFrac: clampSplit(1 - (e.clientX - rect.left) / rect.width) })

    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
  }

  if (!root) {
    return (
      <div className="vc-root">
        <div className="vc-empty">
          <Codicon name="folder-library" size="2rem" />
          <div>{t('empty.chooseHint')}</div>
          <button className="vc-btn" data-primary onClick={() => void pickVault()} type="button">
            {t('empty.chooseVault')}
          </button>
          {grantedChoices}
        </div>
      </div>
    )
  }

  const hasNotes = tabs.length > 0
  const frac = hasNotes ? prefs.noteFrac : 0
  const failed = state.status.error
  const skillsBusy = view !== 'notes' && (skillState.status === 'loading' || skillState.status === 'idle')
  const noNotes = !failed && !state.status.loading && !skillsBusy && (view === 'notes' ? notes.length === 0 : viewGraph.nodes.length === 0)

  const skillProblems =
    view === 'notes'
      ? []
      : skillState.status === 'error'
        ? [
            skillState.error === NO_ACCESS
              ? t('skills.noAccess')
              : skillState.error === 'unavailable'
                ? t('skills.unavailable')
                : t('skills.error', skillState.error)
          ]
        : [
            skillState.failed > 0 ? t('skills.failed', skillState.failed) : '',
            skillState.collisions.length
              ? t('skills.collisions', skillState.collisions.length, skillState.collisions.join(', '))
              : '',
            skillState.warnings.length
              ? t('skills.incomplete', skillState.warnings.map(item => `${item.path || '/'} (${t(`skills.scan.${item.kind}`)})`).join(', '))
              : ''
          ].filter(Boolean)
  const skillProblem = skillProblems.join(' ')
  const noSkillsInBoth =
    view === 'both' && skillState.status === 'ready' && !skillState.skills.length && !skillProblem && notes.length > 0
  // Something is there to draw and no folder hides it, so it is the unlinked-nodes switch that emptied the graph.
  const allUnlinkedOff =
    view !== 'notes' && !shown.nodes.length && viewGraph.nodes.some(node => !isHiddenDir(hiddenInGraph, node.dir))
  const orphanLabel =
    view === 'skills' ? 'graph.orphansSkills' : view === 'both' ? 'graph.orphansBoth' : 'graph.orphans'

  return (
    <div className="vc-root">
      <div className="vc-tree-col" style={{ width: prefs.treeOpen ? '15rem' : '1.75rem' }}>
        {prefs.treeOpen ? (
          <FileTree
            activeRel={active}
            expanded={expanded}
            notes={notes}
            onChangeVault={() => void pickVault()}
            onCopyText={text => {
              void Promise.resolve(copyText?.(text) ?? false).then(ok =>
                store.notify(ok ? 'info' : 'error', ok ? t('tree.pathCopied', text) : t('tree.copyFailed'))
              )
            }}
            onCreate={(dir, name) => store.create(dir, name)}
            onDelete={rel => store.remove(rel)}
            onExpandedChange={next => store.updateVault({ expanded: next })}
            onMove={(rel, dest) => store.move(rel, dest)}
            onOpen={openRel}
            onRename={(rel, name) => store.rename(rel, name)}
            onRescan={() => {
              void store.scan('full')

              if (view !== 'notes') {
                void skills?.load(true)
              }
            }}
            onSwitchVault={next => prefsStore.useVault(next)}
            onToggleCollapse={() => prefsStore.set({ treeOpen: false })}
            onToggleHidden={() => prefsStore.set({ showHidden: !prefs.showHidden })}
            root={root}
            showHidden={prefs.showHidden}
            vaults={prefs.vaults}
          />
        ) : (
          <button
            aria-label={t('tree.expand')}
            className="vc-icon"
            onClick={() => prefsStore.set({ treeOpen: true })}
            style={{ height: '2rem', width: '100%' }}
            title={t('tree.expand')}
            type="button"
          >
            <Codicon name="chevron-right" size="0.8rem" />
          </button>
        )}
      </div>

      <div style={{ display: 'flex', flex: 1, flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
        {warningKey && warningKey !== dismissedWarnings && (
          <div className="vc-banner vc-danger" role="alert">
            <span style={{ flex: 1 }}>{warnings.map(item => t(`warn.${item.kind}`, item.path)).join(' ')}</span>
            <button className="vc-btn" onClick={() => setDismissedWarnings(warningKey)} type="button">
              {t('warn.dismiss')}
            </button>
          </div>
        )}
        {skillProblem && (
          <div className="vc-banner vc-danger" role="alert">
            <span style={{ flex: 1 }}>{skillProblem}</span>
          </div>
        )}
        {noSkillsInBoth && (
          <div className="vc-banner vc-dim" role="status">
            {t('skills.none')}
          </div>
        )}
        {state.notice && (
          <button
            className={`vc-notice ${state.notice.kind === 'error' ? 'vc-danger' : 'vc-dim'}`}
            onClick={() => store.dismissNotice()}
            role="status"
            type="button"
          >
            {state.notice.text}
          </button>
        )}
        <div
          className="vc-main"
          ref={areaRef}
          style={{
            gridTemplateColumns: hasNotes ? `minmax(0,${1 - frac}fr) 6px minmax(0,${frac}fr)` : 'minmax(0,1fr)'
          }}
        >
          <div className="vc-graph-wrap" style={{ minHeight: 0, minWidth: 0, overflow: 'hidden', position: 'relative' }}>
            {failed ? (
              <div className="vc-empty vc-access" role="alert">
                <Codicon name={failed === NO_ACCESS ? 'lock' : 'warning'} size="2rem" />
                <div className={failed === NO_ACCESS ? undefined : 'vc-danger'}>{failed === NO_ACCESS ? t('empty.noAccess') : failed}</div>
                <div className="vc-dim vc-path" title={root}>
                  {t('empty.lastVault', root)}
                </div>
                <div className="vc-actions">
                  <button className="vc-btn" data-primary onClick={() => void pickVault()} type="button">
                    {t('empty.chooseVault')}
                  </button>
                  {failed !== NO_ACCESS && (
                    <button className="vc-btn" onClick={() => void store.scan('full')} type="button">
                      {t('empty.retry')}
                    </button>
                  )}
                </div>
                {failed === NO_ACCESS && <div className="vc-dim">{t('empty.sameFolderHint')}</div>}
                {failed === NO_ACCESS && grantedChoices}
              </div>
            ) : noNotes ? (
              <div className="vc-empty" tabIndex={-1}>
                {/* A failed or partial load already says why; "none found" beside it would contradict it. */}
                {!(view === 'skills' && skillProblem) && <div>{t(view === 'skills' ? 'skills.none' : 'empty.noNotes')}</div>}
                <HiddenControls
                  entries={[...hiddenInGraph]}
                  legendFolders={legendFolders}
                  nodes={viewGraph.nodes}
                  onClear={() => store.clearHiddenInGraph(hiddenInGraph)}
                  onShow={path => store.showInGraph(path)}
                />
              </div>
            ) : (
              <GraphView
                key={view}
                cluster={prefs.cluster}
                edges={prefs.edges}
                fullGraph={viewGraph}
                graph={shown}
                hiddenFolders={hiddenInGraph}
                labels={prefs.labels}
                legendFolders={legendFolders}
                onClearHidden={() => store.clearHiddenInGraph(hiddenInGraph)}
                onHidePath={path => store.hideInGraph(path)}
                onOpen={openRel}
                onShowPath={path => store.showInGraph(path)}
                nestedPositions={view === 'notes' ? vault.nestedPositions : (kept as typeof vault.nestedPositions | undefined)}
                onNestedPositions={positions =>
                  view === 'notes' ? store.setNestedPositions(positions) : void keepSeeds(positions)
                }
                onPositions={(mode, positions) =>
                  view === 'notes' ? store.setPositions(mode, positions) : void keepSeeds(positions)
                }
                onToggleFolder={folder => store.toggleFolderInGraph(folder)}
                onTogglePin={rel => store.togglePin(rel)}
                openRels={openRels}
                onPins={spots => store.setPinPositions(layout, spots)}
                pinned={pinned}
                pinPositions={vault.pinPositions[layout]}
                positions={viewPositions}
                positionsMode={view === 'notes' ? vault.positionsMode : undefined}
                search={search}
                selected={selected}
                tierEdges={!local}
                touched={state.touched}
              />
            )}
            {!failed && !noNotes && allUnlinkedOff && (
              <div className="vc-recover" role="status">
                <div>{t('graph.onlyUnlinked')}</div>
                <button
                  className="vc-btn"
                  onClick={() => prefsStore.set(view === 'both' ? { showOrphans: true, showSkillOrphans: true } : { showSkillOrphans: true })}
                  type="button"
                >
                  {t('graph.showUnlinked')}
                </button>
              </div>
            )}
            {!failed && (!noNotes || skills) && (
              <div className="vc-toolbar">
                <input
                  aria-label={t('graph.search')}
                  onChange={event => setSearch(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Escape') {
                      setSearch('')
                    }
                  }}
                  placeholder={t('graph.search')}
                  type="search"
                  value={search}
                />
                <button
                  aria-pressed={local}
                  className="vc-toggle"
                  data-on={local}
                  disabled={!activeShown}
                  onClick={() => setLocal(!local)}
                  title={t('graph.local')}
                  type="button"
                >
                  <Codicon name="target" size="0.85rem" />
                </button>
                <button
                  aria-label={t(orphanLabel)}
                  aria-pressed={prefs[orphanPref]}
                  className="vc-toggle"
                  data-on={prefs[orphanPref]}
                  onClick={() => prefsStore.set({ [orphanPref]: !prefs[orphanPref] })}
                  title={t(orphanLabel)}
                  type="button"
                >
                  <Codicon name="circle-small" size="0.95rem" />
                </button>
                {skills && (
                  <div aria-label={t('graph.view')} className="vc-seg" role="radiogroup">
                    {VIEWS.map(mode => (
                      <button
                        aria-checked={view === mode}
                        key={mode}
                        onClick={() => prefsStore.set({ view: mode })}
                        role="radio"
                        type="button"
                      >
                        {t(VIEW_LABELS[mode])}
                      </button>
                    ))}
                  </div>
                )}
                {view !== 'notes' && (
                  <button
                    aria-label={t('skills.reload')}
                    className="vc-toggle"
                    onClick={() => void skills?.load(true)}
                    title={t('skills.reload')}
                    type="button"
                  >
                    <Codicon name="refresh" size="0.85rem" />
                  </button>
                )}
                <div aria-label={t('graph.layout')} className="vc-seg" role="radiogroup">
                  {LAYOUTS.map(({ mode, label, title }) => (
                    <button
                      aria-checked={prefs.cluster === mode}
                      key={mode}
                      onClick={() => prefsStore.set({ cluster: mode })}
                      role="radio"
                      title={t(title)}
                      type="button"
                    >
                      {t(label)}
                    </button>
                  ))}
                </div>
                <button
                  aria-label={t('graph.edgesNow', t(prefs.edges ? 'graph.edgesOn' : 'graph.edgesOff'))}
                  aria-pressed={prefs.edges}
                  className="vc-toggle"
                  data-on={prefs.edges}
                  onClick={() => prefsStore.set({ edges: !prefs.edges })}
                  title={t('graph.edgesNow', t(prefs.edges ? 'graph.edgesOn' : 'graph.edgesOff'))}
                  type="button"
                >
                  <Codicon name="git-compare" size="0.9rem" />
                </button>
                <button
                  aria-label={t('graph.labelsNow', t(LABEL_NAMES[prefs.labels]))}
                  className="vc-toggle"
                  data-on={prefs.labels !== 'never'}
                  onClick={() => prefsStore.set({ labels: LABEL_NEXT[prefs.labels] })}
                  title={t('graph.labelsNow', t(LABEL_NAMES[prefs.labels]))}
                  type="button"
                >
                  Aa
                </button>
                {(state.status.loading || skillsBusy) && <span className="vc-dim">…</span>}
              </div>
            )}
          </div>

          {hasNotes && (
            <>
              <div
                aria-orientation="vertical"
                aria-valuemax={100}
                aria-valuemin={0}
                aria-valuenow={Math.round(frac * 100)}
                className="vc-split"
                onDoubleClick={() => prefsStore.set({ noteFrac: 0.5 })}
                onKeyDown={event => {
                  const delta = event.key === 'ArrowLeft' ? STEP : event.key === 'ArrowRight' ? -STEP : 0

                  if (delta) {
                    event.preventDefault()
                    prefsStore.set({ noteFrac: clampSplit(frac + delta) })
                  }
                }}
                onPointerDown={startDrag}
                role="separator"
                tabIndex={0}
              />
              <div style={{ minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
                <NotePane
                  active={active}
                  backlinks={rel => backlinksOf(graph, rel)}
                  getTitles={getTitles}
                  jump={state.jump}
                  notes={tabs}
                  onActivate={rel => store.activate(rel)}
                  onClose={rel => void store.close(rel)}
                  onEdit={(rel, text) => store.edit(rel, text)}
                  onFollow={(target, from) => void store.follow(target, from)}
                  onJumped={() => store.clearJump()}
                  onOpenRel={openRel}
                  onReload={rel => store.reload(rel)}
                  onSave={(rel, force) => void store.save(rel, force)}
                  preview={previewCtx}
                />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
