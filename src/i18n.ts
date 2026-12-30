/**
 * UI strings. Registered through the SDK's plugin i18n (`ctx.i18n.register`) so Hermes can
 * resolve them against the user's language; any locale without a bundle falls back to English.
 * Add a language by adding a sibling object here — keys must match `en`.
 */

export const PLUGIN_ID = 'hermes-plexus'

export const en = {
  common: { close: 'Close', rename: 'Rename' },
  empty: {
    chooseHint: 'Choose the folder that holds your notes.',
    chooseVault: 'Choose vault folder…',
    granted: 'Folders already available to this plugin:',
    lastVault: (path: string) => `Last vault: ${path}`,
    noAccess: 'Hermes no longer has access to this vault folder. Choose it again to grant access.',
    noNotes: 'No notes found in this folder.',
    retry: 'Try again',
    sameFolderHint: 'Choose the same folder to keep your open tabs, pins and layout.',
    openNote: 'Select a note in the graph or file tree.'
  },
  graph: {
    clusterFolder: 'Cluster by folder',
    clusterNested: 'Nested folder regions (notes stay inside their folder)',
    clusterNone: 'No clustering',
    fit: 'Fit',
    announceCovered: (path: string, by: string) => `${path} is already hidden by ${by}`,
    announceHid: (path: string, notes: number) => `Hid ${path}, ${notes} notes`,
    announceShown: (path: string) => `Removed ${path}`,
    announceStill: (path: string, by: string) => `Removed ${path}; still hidden by ${by}`,
    edgesNow: (state: string) => `Edges: ${state}. Click to change.`,
    edgesOff: 'hidden',
    edgesOn: 'shown',
    graphLabel: 'Note graph. Arrow keys move between linked notes, Enter opens the selected note.',
    hiddenGroup: 'Hidden',
    hiddenSuffix: '(hidden)',
    key: 'Shapes and line styles',
    keyNote: 'note',
    keyPath: 'vault path',
    keySkill: 'skill',
    keySkillLink: 'skill wikilink',
    keyWikilink: 'note wikilink',
    skillStats: (skills: number, notes: number, links: number, unresolved: number) =>
      `${skills} skills · ${notes} notes · ${links} links · ${unresolved} unresolved refs`,
    sharedNames: (count: number) => ` · ${count} shared name(s)`,
    view: 'Graph contents',
    viewBoth: 'Both',
    viewNotes: 'Notes',
    viewSkills: 'Skills',
    hideFolder: (path: string, notes: number) => `Hide ${path} (${notes} notes)`,
    labelsNow: (mode: string) => `Note labels: ${mode}. Click to change.`,
    layout: 'Graph layout',
    layoutFolders: 'Folders',
    layoutFree: 'Free',
    layoutNested: 'Nested',
    local: 'Local graph (this note and its neighbours)',
    nestedHelp:
      "Folders are nested regions and notes stay inside their own folder's region, so a note cannot be dragged out of it. Click a region's label to zoom to that folder; click a step of the path or press Escape to go back out. Use Hide or Show in the path bar, or press H on the graph, to toggle the current folder's subtree.",
    notInScan: 'not in current scan',
    pathLabel: 'Folder path',
    pathRoot: 'Vault',
    rootNotes: 'Root notes',
    showAll: 'Show all',
    showFolder: (path: string) => `Show ${path}`,
    subtree: (notes: number) => `${notes} notes in this subtree`,
    onlyUnlinked: 'Everything here is unlinked, and unlinked nodes are turned off.',
    showUnlinked: 'Show unlinked',
    orphans: 'Show unlinked notes',
    orphansBoth: 'Show unlinked notes (unlinked skills follow the Skills view setting)',
    orphansSkills: 'Show unlinked skills',
    search: 'Filter notes… (#tag)',
    stats: (notes: number, links: number) => `${notes} notes · ${links} links`
  },
  note: {
    addToChat: 'Add to chat',
    backlinks: 'Linked from',
    changedOnDisk: 'Changed on disk since it was opened',
    edit: 'Edit',
    loading: 'Loading…',
    openNotes: 'Open notes',
    overwrite: 'Overwrite',
    preview: 'Preview',
    reload: 'Reload from disk',
    saved: 'Saved',
    saving: 'Saving…',
    unsaved: 'Unsaved'
  },
  settings: {
    autosave: 'Autosave delay (ms)',
    chooseSkills: 'Choose folder…',
    chooseVault: 'Choose vault folder…',
    cluster: 'Graph layout',
    hiddenFolders: 'Folders to skip (comma separated)',
    labels: 'Note labels',
    labelsAlways: 'Always',
    labelsAuto: 'When zoomed in',
    labelsNever: 'Never',
    orphans: 'Show notes with no links',
    resetSkills: 'Use Hermes skills',
    skillsDefault: 'Hermes skills (default)',
    skillsRoot: 'Skills folder',
    remoteImages: 'Load images linked from the web in Preview (the image host can see your IP address)',
    vault: 'Vault folder'
  },
  skills: {
    ambiguousRelated: (names: string) => `Related names shared by several skills (linked to the first by id): ${names}`,
    collisions: (count: number, ids: string) =>
      `${count} skill(s) are not shown because they cannot be told apart from another skill: ${ids}`,
    sharedName: (others: string) => `Same name as: ${others}`,
    danglingRelated: (names: string) => `Related skills not found: ${names}`,
    error: (message: string) => `Could not load skills: ${message}`,
    failed: (count: number) => `${count} skill(s) could not be read and are not shown.`,
    noAccess: 'Hermes has no access to the skills folder. Choose it again in Settings, or switch back to Hermes skills.',
    incomplete: (where: string) =>
      `Some folders were unreadable or the scan was truncated, so skills may be missing. First affected: ${where}.`,
    scan: { depth: 'too deeply nested', folders: 'too many folders', truncated: 'too many entries', unreadable: 'unreadable' },
    none: 'No skills found.',
    reload: 'Reload skills',
    unavailable: 'This Hermes Desktop build cannot list skills. Update Hermes, or choose a skills folder in Settings.',
    unresolvedLinks: (names: string) => `Unresolved wikilinks: ${names}`,
    unresolvedPaths: (paths: string) => `Vault paths with no note: ${paths}`
  },
  tree: {
    changeVault: 'Change vault folder',
    collapse: 'Collapse file tree',
    copyObsidian: 'Copy Obsidian link',
    copyPath: 'Copy path',
    copyFailed: 'Copy failed — the clipboard is unavailable.',
    deleteConfirm: 'Delete?',
    expand: 'Expand file tree',
    hideArchive: 'Hide skipped folders',
    nestedNameHint: 'Name (Folder/Name also works)',
    newNote: 'New note',
    newNoteHere: 'New note here',
    pathCopied: (text: string) => `Path copied: ${text}`,
    rescan: 'Rescan vault',
    showArchive: 'Show skipped folders',
    trash: 'Move to trash'
  },
  vault: {
    noteLink: (name: string) => `Open "${name}" in Vault`,
    open: 'Open Vault',
    statusbarToggle: 'Vault button',
    title: 'Vault'
  },
  preview: {
    embedMissing: (name: string) => `Embedded note not found: ${name}`,
    embedTooDeep: 'Embedded too deeply',
    imageMissing: (name: string) => `Image not found: ${name}`,
    openEmbedded: 'Open this note',
    remoteBlocked: (alt: string, host: string) => `${alt ? `${alt} · ` : ''}Image from ${host} not loaded`,
    remoteLoad: 'Load remote images',
    remoteWhy: 'Loading an image from the web tells its host your IP address and when you opened this note. You can turn this off again in Settings → Plugins → Vault.'
  },
  warn: {
    depth: (path: string) =>
      `Some folders were skipped: nesting deeper than 32 levels near "${path || '/'}" (possible symlink loop). Notes inside are not shown.`,
    dismiss: 'Dismiss',
    folders: (path: string) =>
      `Stopped after 10,000 folders near "${path || '/'}" (possible symlink loop). Some notes are not shown.`,
    truncated: (path: string) => `"${path || '/'}" has more entries than Hermes can list, so some notes are not shown.`,
    unreadable: (path: string) => `Could not read "${path || '/'}", so notes inside are not shown.`,
    notFound: (name: string) => `Note not found: ${name}`,
    linksRewritten: (count: number, notes: number) => `Updated ${count} link(s) in ${notes} note(s).`,
    linksSkipped: (names: string) => `Could not update links in: ${names}`
  }
}

