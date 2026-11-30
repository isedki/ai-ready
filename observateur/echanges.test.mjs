import test from 'node:test'
import assert from 'node:assert/strict'
import { messageTape, coupe, parJour } from './echanges.mjs'

const u = (content, extra = {}) => ({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-11-26T09:00:00Z', message: { content }, ...extra })

test('garde le message tapé, y compris envoyé pendant le travail', () => {
  assert.equal(messageTape(u('plus rien ne fonctionne')), 'plus rien ne fonctionne')
  assert.equal(messageTape({ type: 'attachment', attachment: { type: 'queued_command', origin: { kind: 'human' }, prompt: 'apprendre de moi' } }), 'apprendre de moi')
})

test('écarte système, autres sessions, consignes et résultats d’outils', () => {
  for (const o of [u('x', { isMeta: true }), u('x', { isCompactSummary: true }), u('x', { isSidechain: true }),
    u('x', { origin: { kind: 'peer' } }), u('x', { origin: null }), u('Tu es un agent de développement'), u('<bash-input>cat .env</bash-input>'),
    u('<scheduled-task name="a">x'), u([{ type: 'tool_result' }]), u('<system-reminder>x</system-reminder>')])
    assert.equal(messageTape(o), null)
})

test('le contenu collé n’est pas recopié', () => {
  assert.equal(messageTape(u('voici <pasted_content id="1">SECRET</pasted_content id="1"> ok')), 'voici [contenu collé] ok')
})

test('texte gardé tel quel, coupé seulement s’il est très long', () => {
  assert.equal(coupe('mail à Jean, a@b.com'), 'mail à Jean, a@b.com')
  assert.ok(coupe('x'.repeat(3000)).endsWith('[…coupé]'))
})

test('par jour, sans doublon entre sessions, filtré par date', () => {
  const l = [u('a'), u('a'), u('b', { timestamp: '2026-11-01T09:00:00Z' })].map((o, i) => ({ ligne: JSON.stringify(o), session: 's' + i }))
  const j = parJour(l, '2026-11-20')
  assert.deepEqual(Object.keys(j), ['2026-11-26'])
  assert.equal(j['2026-11-26'].length, 1)
})
