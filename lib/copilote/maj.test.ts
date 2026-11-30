import assert                                        from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir }                                    from 'node:os'
import { join }                                      from 'node:path'
import { test }                                      from 'node:test'
import { ingestPaths, pruneMissing }                 from './ingest'
import { alerte, bilanSemaine, compter, dateDe, exportsPerimes, ingererConversations, ingererSuivi, mailProfessionnel, reessayer } from './maj'
import { search }                                    from './search'
import { openStore, upsertSource }                   from './store'

const neuf = () => { const d = mkdtempSync(join(tmpdir(), 'maj-')); return { d, db: openStore(join(d, 'base.sqlite')) } }
const poser = (f: string, v: unknown) => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, JSON.stringify(v)) }

test('prune ne retire que les fichiers supprimés du dossier donné', async () => {
  const { d, db } = neuf()
  const dossier = join(d, 'depot'), voisin = join(d, 'depot-bis')
  mkdirSync(dossier); mkdirSync(voisin)
  writeFileSync(join(dossier, 'a.md'), 'Compte rendu du flux de facturation, version A.')
  writeFileSync(join(voisin, 'b.md'), 'Compte rendu du flux de recouvrement, version B.')
  await ingestPaths(db, [dossier, voisin])
  upsertSource(db, { uri: '/tmp/ailleurs/cloud.md', kind: 'doc', title: 'Venu du cloud', sha256: 'x' }, [{ text: 'texte venu d’une session cloud' }])
  rmSync(join(dossier, 'a.md')); rmSync(join(voisin, 'b.md'))
  assert.equal(pruneMissing(db, []), 0)
  assert.equal(pruneMissing(db, [join(d, 'non-monte')]), 0)
  assert.equal(pruneMissing(db, [dossier]), 1)
  assert.equal(compter(db).sources, 2)
})

test('synthèses : injectées une fois, remplacées si elles changent, secrets masqués', async () => {
  const { d, db } = neuf()
  const s = join(d, 'suivi')
  poser(join(s, 'actions', 'a001.json'), { title: 'Flux CreditSet', events: [{ d: '2026-11-26', what: 'flux ouvert, mot de passe : Zz9!secret42' }] })
  poser(join(s, 'profil', 'profil-2026-11-24.json'), { date: '2026-11-24', objectifs: [{ objectif: 'ancien objectif obsolete' }] })
  poser(join(s, 'profil', 'profil-2026-11-25.json'), { date: '2026-11-25', objectifs: [{ objectif: 'objectif courant' }] })
  poser(join(s, 'kb', 'p-regles.json'), { chunks: [{ id: 'rg-0', kind: 'regle', title: 'Règle zéro', text: 'toujours sourcer', date: '2026-11-20' }] })
  poser(join(s, 'livrables', 'x.json'), { title: 'collection non retenue' })
  const r = ingererSuivi(db, s)
  assert.deepEqual([r.added, r.failed.length], [3, 0])
  assert.equal(ingererSuivi(db, s).unchanged, 3)
  const tout = (db.prepare('SELECT text FROM chunks').all() as { text: string }[]).map(c => c.text).join('\n')
  assert.ok(!tout.includes('Zz9!secret42'))
  assert.ok(tout.includes('objectif courant') && !tout.includes('obsolete'))
  assert.ok(tout.includes('vérifier dans la source'))
  poser(join(s, 'actions', 'a001.json'), { title: 'Flux CreditSet', events: [{ d: '2026-11-27', what: 'reste le développement' }] })
  assert.equal(ingererSuivi(db, s).replaced, 1)
  assert.equal((await search(db, 'CreditSet développement', { k: 3 }))[0].date, '2026-11-27')
})

test('les messages mot pour mot ne sont jamais injectés', () => {
  const { d, db } = neuf()
  const c = join(d, 'conv')
  poser(join(c, '2026-11-26.json'), { date: '2026-11-26', frictions: ['attente'] })
  poser(join(c, '2026-11-26.messages.json'), { messages: ['texte brut interdit'] })
  assert.equal(ingererConversations(db, c).added, 1)
  assert.equal(compter(db).sources, 1)
})

test('filtre des mails : domaines professionnels et sous-domaines seulement', () => {
  const dom = ['inwi.ma', 'atos.ai']
  assert.ok(mailProfessionnel('"Nom" <a.b@inwi.ma>', dom))
  assert.ok(mailProfessionnel('x@mta3.mail-pro.inwi.ma', dom))
  assert.ok(!mailProfessionnel('x@gmail.com', dom))
  assert.ok(!mailProfessionnel('x@faux-inwi.ma', dom))
  assert.ok(!mailProfessionnel('x@inwi.ma.exemple.com', dom))
  assert.ok(!mailProfessionnel('"a@inwi.ma" <x@exemple.com>', dom))
  assert.ok(!mailProfessionnel('', dom))
})

test('dates et alerte de contrôle', () => {
  assert.equal(dateDe('fr-20261125', {}), '2026-11-25')
  assert.equal(dateDe('2026-11-26', {}), '2026-11-26')
  assert.equal(dateDe('a001', { created: '2026-11-01', events: [{ d: '2026-11-09' }] }), '2026-11-09')
  assert.equal(alerte({ sources: 10, passages: 100 }, { sources: 12, passages: 99 }), null)
  assert.match(alerte({ sources: 10, passages: 100 }, { sources: 9, passages: 100 })!, /perdu/)
  assert.match(alerte({ sources: 10, passages: 100 }, { sources: 10, passages: 50 })!, /perdu/)
})

test('reprises : les pannes 5xx sont retentées, les refus ne le sont pas', async () => {
  let n = 0
  assert.equal(await reessayer(async () => { if (++n < 3) throw new Error('Google 500 : Internal error'); return 'ok' }, [1, 1, 1]), 'ok')
  assert.equal(n, 3)
  n = 0
  await assert.rejects(reessayer(async () => { n++; throw new Error('Google 503 : indisponible') }, [1, 1]))
  assert.equal(n, 3)
  n = 0
  await assert.rejects(reessayer(async () => { n++; throw new Error('Google 403 : interdit') }, [1, 1]))
  assert.equal(n, 1)
})

test('exports périmés ou manquants signalés, et bilan de la semaine', () => {
  const { d } = neuf()
  const s = join(d, 'suivi')
  for (const c of ['kb', 'actions', 'jour', 'retours', 'frictions']) poser(join(s, c, 'a.json'), {})
  assert.deepEqual(exportsPerimes(s, 20), ['profil'])
  assert.deepEqual(exportsPerimes(s, 20, Date.now() + 21 * 3_600_000), ['kb', 'actions', 'jour', 'retours', 'frictions', 'profil'])
  const t = Date.parse('2026-11-27T17:00:00Z')
  const p = (quand: string, apres: number, echecs: string[] = []) => ({ quand, avant: { sources: 10, passages: 100 }, apres: { sources: apres, passages: apres * 10 }, echecs })
  assert.equal(bilanSemaine([], t).probleme, true)
  assert.equal(bilanSemaine([p('2026-11-01T16:00:00Z', 12)], t).probleme, true)
  assert.equal(bilanSemaine([p('2026-11-26T16:00:00Z', 12)], t).probleme, false)
  assert.match(bilanSemaine([p('2026-11-26T16:00:00Z', 12, ['Mails'])], t).lignes.join(' '), /Mails/)
  assert.match(bilanSemaine([p('2026-11-26T16:00:00Z', 8)], t).lignes.join(' '), /ALERTE/)
})

test('bilan : un passage arrêté en route compte comme un échec, sans totaux', () => {
  const b = bilanSemaine([{ quand: '2026-11-26T16:00:00Z', echecs: ['arrêt : base occupée'] }], Date.parse('2026-11-27T17:00:00Z'))
  assert.equal(b.probleme, true)
  assert.match(b.lignes.join(' '), /arrêt : base occupée/)
})
