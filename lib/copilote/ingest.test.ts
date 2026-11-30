import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { fullThreadText } from './ingest'

function kbWith(messages: Record<string, unknown>[]): DatabaseSync {
  const kb = new DatabaseSync(':memory:')
  kb.exec(`CREATE TABLE messages (id TEXT, thread_id TEXT, date TEXT, from_addr TEXT, to_addrs TEXT, cc_addrs TEXT,
    body_clean TEXT, body_quoted TEXT, is_noise INTEGER DEFAULT 0)`)
  const ins = kb.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?)')
  for (const m of messages) ins.run(m.id as string, 't1', m.date as string, m.from as string, '[{"addr":"a@x"}]', '[]', m.body as string, (m.quoted as string) ?? null, 0)
  return kb
}
const header = 'Subject: Sujet\nParticipants:\n- a@x\n\n[1] … texte tronqué'

test('un long fil n\'est jamais coupé au milieu', () => {
  const big = 'x'.repeat(30_000)
  const kb = kbWith([1, 2, 3].map(n => ({ id: `m${n}`, date: `2026-09-1${n}T10:00`, from: 'b@y', body: `${n}:${big}` })))
  const t = fullThreadText(kb, 't1', header)!
  assert.ok(t.length > 90_000)
  assert.doesNotMatch(t, /not included/)
  assert.match(t, /\[3\] 2026-09-13 10:00 \| From: b@y/)
})

test('l\'historique cité d\'un message intermédiaire est conservé, sans doublon', () => {
  const q15 = 'De : A le 15/09 : version révisée incluant le lot B ' + 'y'.repeat(100)
  const q16 = 'De : B le 16/09 : montant arrêté à 100 unités. ' + q15
  const kb = kbWith([
    { id: 'm1', date: '2026-09-16T10:00', from: 'b@x', body: 'Question', quoted: q16 },
    { id: 'm2', date: '2026-09-17T10:00', from: 'c@x', body: 'Réponse', quoted: 'court' },
    { id: 'm3', date: '2026-09-18T10:00', from: 'd@x', body: 'Suite', quoted: q15 },
  ])
  const t = fullThreadText(kb, 't1', header)!
  assert.match(t, /100 unités/)
  assert.match(t, /incluant le lot B/)
  assert.equal((t.match(/historique cité/g) ?? []).length, 1)   // q15 est contenu dans q16
  assert.ok(t.startsWith('Subject: Sujet'))
})

test('sans messages stockés, on garde le texte existant', () => {
  assert.equal(fullThreadText(kbWith([]), 't1', header), null)
})

test('une réponse ou un transfert n\'est jamais classé newsletter', async () => {
  const { noiseReason } = await import('../kb/clean')
  const footer = 'Merci. Pour vous désinscrire de ces notifications, cliquez ici.'
  assert.equal(noiseReason({ from: 'a@x', subject: 'RE: Affectation du ticket N° 123', body: footer }), null)
  assert.equal(noiseReason({ from: 'a@x', subject: 'FW: La demande numéro 42 est créée', body: footer }), null)
  assert.equal(noiseReason({ from: 'promo@x', subject: 'Nouveautés du mois', body: footer }), 'newsletter')
})

test('prune ne retire jamais une source dont le dossier n\'existe pas ici', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { pruneMissing } = await import('./ingest')
  const { openStore, upsertSource } = await import('./store')
  const dir = mkdtempSync(join(tmpdir(), 'prune-'))
  const db = openStore(join(dir, 'base.sqlite'))
  const gone = join(dir, 'supprime.pdf'); writeFileSync(gone, 'x'); rmSync(gone)
  const elsewhere = '/dossier/d-une/autre-machine/doc.pdf'
  for (const uri of [gone, elsewhere]) upsertSource(db, { uri, kind: 'doc', title: uri, date: null, author: null, sha256: uri }, [{ text: 'texte', heading: null, locator: null }])
  assert.equal(pruneMissing(db), 1)
  const left = (db.prepare('SELECT uri FROM sources').all() as { uri: string }[]).map(r => r.uri)
  assert.deepEqual(left, [elsewhere])
})
