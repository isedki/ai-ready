#!/usr/bin/env node
// Échanges avec l'assistant : les messages TAPÉS par la personne, mot pour mot, sans modèle,
// pour que l'agent PO étudie ses corrections et ses frustrations.
//   node observateur/echanges.mjs [--jours 14] [--sec]     (--sec : compte seulement, n'écrit rien)
// Lit les transcripts Claude Code du projet (~/.claude/projects/*ai-ready*), écrit
// « Observateur · conversations/AAAA-MM-JJ.messages.json » (Drive). Jour et heure en UTC (= Maroc).
// Aucun masquage du texte (décision d'Issam, 26/11, pour simplifier). Messages longs coupés à 2000 caractères.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isMain } from './lib.mjs'
import { driveRoots } from './savoir.mjs'

const MAX = 2000

/** Le texte tapé par la personne, ou null (système, autre session, tâche planifiée, consigne d'agent). */
export function messageTape(o) {
  let origin, content
  if (o?.type === 'user') {
    if (o.isMeta || o.isCompactSummary || o.isSidechain) return null
    origin = o.origin; content = o.message?.content
  } else if (o?.type === 'attachment' && o.attachment?.type === 'queued_command') {
    if (o.attachment.isMeta || o.isSidechain) return null
    origin = o.attachment.origin; content = o.attachment.prompt
  } else return null
  if (origin?.kind !== 'human') return null
  if (Array.isArray(content)) {
    if (content.some(x => x?.type === 'tool_result')) return null
    content = content.filter(x => x?.type === 'text').map(x => x.text).join('\n')
  }
  if (typeof content !== 'string') return null
  const t = content
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<pasted_content\b[^>]*>[\s\S]*?<\/pasted_content[^>]*>/g, '[contenu collé]')
    .trim()
  if (!t || /^(<command-|<local-command|<bash-|<scheduled-task|<cross-session|<task-notification|Tu es |You are )/.test(t)) return null
  return t
}

export const coupe = t => (t.length > MAX ? t.slice(0, MAX) + ' […coupé]' : t)

/** { 'AAAA-MM-JJ': [{heure, session, texte}] } à partir de lignes [{ligne, session}], sans doublon. */
export function parJour(lignes, depuis) {
  const vus = new Set(), jours = {}
  for (const { ligne, session } of lignes) {
    let o; try { o = JSON.parse(ligne) } catch { continue }
    const brut = messageTape(o)
    if (!brut || typeof o.timestamp !== 'string') continue
    const jour = o.timestamp.slice(0, 10), heure = o.timestamp.slice(11, 16)
    if (depuis && jour < depuis) continue
    const cle = `${jour} ${heure} ${brut}` // une session dupliquée (fork) répète les mêmes messages
    if (vus.has(cle)) continue
    vus.add(cle)
    ;(jours[jour] ??= []).push({ heure, session: session.slice(0, 8), texte: coupe(brut) })
  }
  for (const l of Object.values(jours)) l.sort((a, b) => a.heure.localeCompare(b.heure))
  return jours
}

function* lignesDuProjet(base, depuisMs) {
  if (!existsSync(base)) return
  for (const d of readdirSync(base).filter(n => n.includes('ai-ready')))
    for (const f of readdirSync(join(base, d)).filter(n => n.endsWith('.jsonl'))) {
      let contenu; try { contenu = readFileSync(join(base, d, f), 'utf8') } catch { continue }
      for (const ligne of contenu.split('\n'))
        if (ligne.includes('"human"')) yield { ligne, session: f }
    }
}

export function main(argv = process.argv.slice(2), home = homedir()) {
  const i = argv.indexOf('--jours'), n = i >= 0 ? Number(argv[i + 1]) : 14
  const depuis = new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
  const jours = parJour(lignesDuProjet(join(home, '.claude', 'projects')), depuis)
  const compte = Object.entries(jours).sort().map(([j, l]) => `${j} : ${l.length}`)
  if (!compte.length) { console.error('ÉCHEC : aucun message trouvé (format des transcripts changé ?).'); return 1 }
  if (argv.includes('--sec')) { console.log(compte.join('\n')); return 0 }
  const roots = driveRoots(home)
  const root = roots.find(r => existsSync(join(r, 'Observateur · conversations')))
  if (!root) { console.error('ÉCHEC : dossier Drive « Observateur · conversations » introuvable.'); return 1 }
  const dir = join(root, 'Observateur · conversations')
  mkdirSync(dir, { recursive: true })
  let ecrits = 0
  for (const [jour, messages] of Object.entries(jours)) {
    const f = join(dir, `${jour}.messages.json`)
    const contenu = JSON.stringify({ date: jour, source: 'messages tapés, projet ai-ready, Claude Code sur ce Mac ; texte non masqué', total: messages.length, messages }, null, 1)
    if (existsSync(f) && readFileSync(f, 'utf8') === contenu) continue
    writeFileSync(f, contenu); ecrits++
  }
  console.log(`${compte.join('\n')}\nFichiers écrits : ${ecrits}`)
  return 0
}
if (isMain(import.meta.url)) process.exitCode = main()
