import { describe, expect, it } from 'vitest'

import { drawnEdges } from './edges'
import { buildGraph, filterGraph, indexNote, matchesSearch, radiusOf } from './model'
import {
  buildViewGraph,
  extractMdPaths,
  indexSkills,
  isExcludedSkillPath,
  parseSkill,
  relatedEdges,
  type SkillDoc,
  skillHues,
  vaultRelOfPath
} from './skills'

const ROOT = 'C:\\Users\\x\\HermesMemory'

const md = (frontmatter: string, body = ''): string => `---\n${frontmatter}\n---\n${body}`

const doc = (name: string, frontmatter = '', body = '', category = 'research'): SkillDoc => ({
  category,
  dir: name,
  text: md(`name: ${name}\n${frontmatter}`, body)
})

const vault = buildGraph([
  indexNote('Projects/Job-Search/Job-Search.md', ''),
  indexNote('Projects/Plan.md', '[[Job-Search]]'),
  indexNote('Deep/er/Plan.md', ''),
  indexNote('My Notes/A B.md', '')
])

describe('parseSkill', () => {
  it('reads the flat fields', () => {
    const skill = parseSkill(doc('a', 'description: Does A\ntags: [One, "#two"]\nrelated_skills: [b, c]'))

    expect(skill).toMatchObject({
      description: 'Does A',
      id: 'skill:research/a',
      name: 'a',
      related: ['b', 'c'],
      tags: ['one', 'two']
    })
  })

  it('reads the metadata.hermes nested forms, and prefers a non-empty top-level value', () => {
    const nested = 'metadata:\n  hermes:\n    tags:\n      - Deep\n    related_skills:\n      - b'

    expect(parseSkill(doc('a', nested))).toMatchObject({ related: ['b'], tags: ['deep'] })
    expect(parseSkill(doc('a', `related_skills: []\n${nested}`)).related).toEqual(['b'])
    expect(parseSkill(doc('a', `related_skills: [c]\n${nested}`)).related).toEqual(['c'])
  })

  it('accepts a comma-separated string and a folded description', () => {
    const skill = parseSkill(doc('a', 'related_skills: b, c\ndescription: >-\n  two\n  lines'))

    expect(skill.related).toEqual(['b', 'c'])
    expect(skill.description).toBe('two lines')
  })

  it('falls back to key: value lines on malformed YAML instead of throwing', () => {
    const skill = parseSkill(doc('a', 'description: broken: "yaml\nrelated_skills: [b, c]\ntags: x'))

    expect(skill.name).toBe('a')
    expect(skill.related).toEqual(['b', 'c'])
    expect(skill.tags).toEqual(['x'])
  })

  it('copes with no frontmatter, a BOM, CRLF and odd value types', () => {
    expect(parseSkill({ category: '', dir: 'bare', text: '# Bare' })).toMatchObject({ id: 'skill:general/bare', name: 'bare' })
    expect(parseSkill({ category: 'c', dir: 'd', text: '\uFEFF---\r\nname: e\r\n---\r\nbody' }).name).toBe('e')
    expect(parseSkill(doc('a', 'related_skills: {x: 1}\ntags: 5\nmetadata: text')).related).toEqual([])
    expect(parseSkill({ category: 'c', dir: 'd', text: '---\n- just\n- a list\n---\n' }).name).toBe('d')
  })

  it('does not let the fallback promote fields from indented lines', () => {
    const skill = parseSkill(
      doc('a', 'broken: "yaml\nexample:\n  name: other\n  related_skills: [b]\n  metadata: x\n  tags: y')
    )

    expect(skill).toMatchObject({ name: 'a', related: [], tags: [] })
  })

  it.each([
    ['adjacent fences', '---\n---\n[[lost]]\n---\n[[kept]]'],
    ['a header', '---\nname: x\n---\n[[lost]]\n---\n[[kept]]'],
    ['CRLF fences', '---\r\n---\r\n[[lost]]\r\n---\r\n[[kept]]']
  ])('ends the frontmatter at the first closing fence after %s', (_case, text) => {
    expect(parseSkill({ category: 'c', dir: 'd', text }).links).toEqual(['lost', 'kept'])
  })

  it('masks indented fences, up to three spaces', () => {
    const body = '  ~~~\n[[a]]\n  ~~~\n   ```md\n[[b]]\n   ```\n[[c]]'

    expect(parseSkill(doc('a', '', body)).links).toEqual(['c'])
  })

  it('stringifies scalars as upstream does, keeping dates as written', () => {
    const skill = parseSkill({
      category: 'c',
      dir: 'd',
      text: md('name: 2024-01-02\ndescription: true\nrelated_skills: [2024-03-04, false, 7]')
    })

    expect(skill).toMatchObject({ description: 'True', name: '2024-01-02', related: ['2024-03-04', 'False', '7'] })
    expect(parseSkill({ category: 'c', dir: 'd', text: md('name: false') }).name).toBe('d')
  })

  it('takes wikilinks from the body but not from code', () => {
    const skill = parseSkill(doc('a', '', 'See [[Plan]] and [[Job-Search#Roles|roles]].\n```\n[[ -f x ]]\n```\n`[[nope]]`'))

    expect(skill.links).toEqual(['Plan', 'Job-Search'])
  })
})

describe('vault path references', () => {
  it('finds Windows .md paths, in code too, with spaces and either slash', () => {
    const text = [
      'read `C:\\Users\\Larry\\HermesMemory\\Projects\\Job-Search\\Job-Search.md` first',
      '"C:/Users/y/HermesMemory/My Notes/A B.md" § x',
      'json: C:\\\\HermesMemory\\\\Projects\\\\Plan.md',
      'https://example.com/readme.md and C:\\x\\file.mdx'
    ].join('\n')

    expect(extractMdPaths(text)).toEqual([
      'C:/Users/Larry/HermesMemory/Projects/Job-Search/Job-Search.md',
      'C:/Users/y/HermesMemory/My Notes/A B.md',
      'C:/HermesMemory/Projects/Plan.md'
    ])
  })

  it('ignores a drive segment inside a URL, but not a path after one', () => {
    expect(extractMdPaths('https://host/C:/V/A.md and https://h/?at=file:///C:/V/B.md')).toEqual([])
    expect(extractMdPaths('https://host/x C:/V/A.md, {"url":"https://host","path":"C:/V/B.md"}')).toEqual([
      'C:/V/A.md',
      'C:/V/B.md'
    ])
  })

  it('takes the drive path out of a file URL', () => {
    expect(extractMdPaths('[a](file:///C:/V/A.md) <FILE://localhost/C:/V/B.md> https://host/C:/V/C.md')).toEqual([
      'C:/V/A.md',
      'C:/V/B.md'
    ])
  })

  it('does not cut a longer file name down to .md, and keeps a sentence period out', () => {
    expect(extractMdPaths('C:/V/A.md.bak')).toEqual([])
    expect(extractMdPaths('C:/V/A.md.bak then D:/V/B.md')).toEqual(['D:/V/B.md'])
    expect(extractMdPaths('C:/V/A.md.bak then B.md, C:/V/C.mdx then D.md')).toEqual([])
    expect(extractMdPaths('Read C:/V/A.md. Then C:/V/B.md.v2.md')).toEqual(['C:/V/A.md', 'C:/V/B.md.v2.md'])
  })

  it('passes through a folder named like a note', () => {
    expect(extractMdPaths('C:/V/B.md/Sub.md and C:\\V\\C.md\\D.md')).toEqual(['C:/V/B.md/Sub.md', 'C:/V/C.md/D.md'])
    expect(extractMdPaths('"C:\\\\V\\\\A.md\\" / x')).toEqual(['C:/V/A.md'])
  })

  it('allows apostrophes in a path without running past a closing single quote', () => {
    expect(extractMdPaths("C:/V/Larry's notes/James' list.md and 'C:/V/Sam's.md'")).toEqual([
      "C:/V/Larry's notes/James' list.md",
      "C:/V/Sam's.md"
    ])
    expect(extractMdPaths("open('C:/V/data', 'other.md')")).toEqual([])
  })

  it('takes the part after the vault folder name', () => {
    expect(vaultRelOfPath('D:/other/hermesmemory/A/B.md', ROOT)).toBe('A/B.md')
    expect(vaultRelOfPath('C:/elsewhere/A.md', ROOT)).toBeNull()
  })
})

describe('relatedEdges', () => {
  it('needs both ends, de-duplicates both directions, drops self-links and reports dangling names', () => {
    const skills = indexSkills([
      doc('a', 'related_skills: [b, b, a, ghost]'),
      doc('b', 'related_skills: [a]'),
      doc('c')
    ])
    const { dangling, edges } = relatedEdges(skills)

    expect(edges).toEqual([{ kind: 'related', source: 'skill:research/a', target: 'skill:research/b' }])
    expect([...dangling]).toEqual([['skill:research/a', ['ghost']]])
  })

  it('keeps a slash in a name from colliding with a nested category', () => {
    const ids = indexSkills([
      { category: 'a', dir: 'x', text: md('name: b/c') },
      { category: 'a/b', dir: 'y', text: md('name: c') }
    ]).map(skill => skill.id)

    expect(new Set(ids).size).toBe(2)
    expect(ids).toContain('skill:a/b%2Fc')
  })

  it('marks skills that share a name, and references to such a name', () => {
    const skills = indexSkills([doc('a', '', '', 'Z'), doc('a', '', '', 'A'), doc('b', 'related_skills: [a]')])
    const graph = buildViewGraph(vault, skills, 'skills', ROOT)
    const byId = new Map(graph.nodes.map(node => [node.id, node]))

    expect(byId.get('skill:Z/a')!.sharedWith).toEqual(['A/a'])
    expect(byId.get('skill:research/b')!.ambiguousRelated).toEqual(['a'])
    // Deterministic whatever order the source listed them in: the first by id.
    expect(graph.edges).toEqual([{ kind: 'related', source: 'skill:research/b', target: 'skill:A/a' }])
  })

  it('resolves a shared name to the first skill, and keeps one node per id', () => {
    const skills = indexSkills([doc('a', '', '', 'x'), doc('a', '', '', 'y'), doc('a', '', '', 'x'), doc('b', 'related_skills: [a]')])

    expect(skills.map(skill => skill.id)).toEqual(['skill:research/b', 'skill:x/a', 'skill:y/a'])
    expect(relatedEdges(skills).edges[0]!.target).toBe('skill:x/a')
  })
})

describe('buildViewGraph', () => {
  const skills = indexSkills([
    doc(
      'a',
      'tags: [jobs]\nrelated_skills: [b, ghost]',
      '[[Plan]] [[Missing]] `C:\\Users\\x\\HermesMemory\\Projects\\Job-Search\\Job-Search.md` ' +
        'C:\\Users\\x\\HermesMemory\\Projects\\Plan.md C:\\Users\\x\\HermesMemory\\Gone.md C:\\tmp\\other.md'
    ),
    doc('b'),
    doc('lonely')
  ])

  it('leaves the vault graph itself in the notes view', () => {
    expect(buildViewGraph(vault, skills, 'notes', ROOT)).toBe(vault)
  })

  it('draws only skills and their related edges in the skills view, unlinked ones included', () => {
    const graph = buildViewGraph(vault, skills, 'skills', ROOT)

    expect(graph.nodes.map(node => node.id)).toEqual(['skill:research/a', 'skill:research/b', 'skill:research/lonely'])
    expect(graph.edges.map(edge => edge.kind)).toEqual(['related'])
    expect(graph.nodes[2]!.degree).toBe(0)
    expect(radiusOf(graph.nodes[2]!)).toBe(3)
    expect(
      filterGraph(graph, { hiddenFolders: new Set(), local: null, showOrphans: false }).nodes
    ).toHaveLength(3)
    expect(
      filterGraph(graph, { hiddenFolders: new Set(), local: null, showOrphans: false, showSkillOrphans: false }).nodes
    ).toHaveLength(2)
  })

  it('adds wikilink and path edges into the vault in the combined view, one per note', () => {
    const graph = buildViewGraph(vault, skills, 'both', ROOT)
    const fromA = graph.edges.filter(edge => edge.source === 'skill:research/a')

    expect(fromA).toEqual([
      { kind: 'related', source: 'skill:research/a', target: 'skill:research/b' },
      // The bare name resolves to the shallowest note, as a vault wikilink would; the path to it adds no second edge.
      { kind: 'link', source: 'skill:research/a', target: 'Projects/Plan.md' },
      { kind: 'path', source: 'skill:research/a', target: 'Projects/Job-Search/Job-Search.md' }
    ])
    expect(graph.nodes.find(node => node.id === 'skill:research/a')).toMatchObject({
      degree: 3,
      unresolved: { links: ['Missing'], paths: ['C:/Users/x/HermesMemory/Gone.md'], related: ['ghost'] }
    })
    expect(graph.nodes.find(node => node.id === 'Projects/Plan.md')!.degree).toBe(2)
    expect(vault.nodes.find(node => node.id === 'Projects/Plan.md')!.degree).toBe(1)
    expect(graph.edges[0]).toEqual(vault.edges[0])
  })

  it('keeps a skill apart from a note of the same name', () => {
    const notes = buildGraph([indexNote('research/a.md', '')])
    const graph = buildViewGraph(notes, indexSkills([doc('a', '', '[[a]]')]), 'both', ROOT)
    const ids = graph.nodes.map(node => node.id)

    expect(ids).toEqual(['research/a.md', 'skill:research/a'])
    expect(new Set(ids).size).toBe(ids.length)
    expect(graph.edges).toEqual([{ kind: 'link', source: 'skill:research/a', target: 'research/a.md' }])
  })

  it('searches skills by name, category and tag, not by the namespace', () => {
    const [a] = buildViewGraph(vault, skills, 'skills', ROOT).nodes

    expect(matchesSearch(a!, '#job')).toBe(true)
    expect(matchesSearch(a!, 'research/')).toBe(true)
    expect(matchesSearch(a!, 'skill')).toBe(false)
  })

  it('carries the edge kind through to drawing', () => {
    const graph = buildViewGraph(vault, skills, 'both', ROOT)
    const drawn = drawnEdges(new Map(graph.nodes.map(node => [node.id, node])), graph.edges)

    expect(drawn.map(edge => edge.kind)).toEqual([undefined, 'related', 'link', 'path'])
  })
})

describe('skill folders and colours', () => {
  it('excludes archives and dependency trees, not the .hermes home', () => {
    expect(isExcludedSkillPath('C:\\h\\skills\\.archive\\x')).toBe(true)
    expect(isExcludedSkillPath('/h/skills/a/node_modules/b')).toBe(true)
    expect(isExcludedSkillPath('/home/u/.hermes/skills/a/b')).toBe(false)
  })

  it('keeps a category colour when another category appears before it', () => {
    expect(skillHues(['skill:aaa', 'skill:zoo']).get('skill:zoo')).toBe(skillHues(['skill:zoo']).get('skill:zoo'))
  })

  it('assigns category hues and ignores vault folders', () => {
    const hues = skillHues(['skill:b', 'Projects', 'skill:a'])

    expect([...hues.keys()]).toEqual(['skill:b', 'skill:a'])
    expect(hues.get('skill:a')).not.toBe(hues.get('skill:b'))
  })
})
