/**
 * Mise à jour de la base Copilote, sans appel à un modèle.
 *
 *   npm run copilote:maj              mails Gmail, synthèses des agents, documents déposés
 *   npm run copilote:maj -- --essai   la même chose sur des COPIES des bases (rien n'est modifié)
 *   npm run copilote:maj -- --bilan   contrôle global : passages des 7 derniers jours (lecture seule)
 *   Options : --sans-mails · --depuis AAAA-MM-JJ (début de la lecture des mails)
 *
 * Étapes : sauvegarde → mails (Gmail en lecture, accès du pilote) → Suivi (exports déposés dans
 * ~/ai-ready-depot/suivi) → résumés de conversation (Drive) → documents (~/ai-ready-depot/entrant)
 * → contrôle. Ne supprime jamais de source (ni prune, ni watch).
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir }                      from 'node:os'
import { join }                         from 'node:path'
import { DatabaseSync }                 from 'node:sqlite'
import { closeDb, openDb }              from '../lib/kb/db'
import { ingestEmlDir }                 from '../lib/kb/ingest/eml'
import { buildThreads, unifyExchangeAddresses } from '../lib/kb/threads'
import { importEmailKb, ingestPaths, type IngestReport } from '../lib/copilote/ingest'
import { alerte, bilanSemaine, compter, exportsPerimes, ingererConversations, ingererSuivi, mailProfessionnel, reessayer, type Passage } from '../lib/copilote/maj'
import { openStore, type Store }        from '../lib/copilote/store'

const argv = process.argv.slice(2)
const essai = argv.includes('--essai')
const opt = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined }

const DEPOT = process.env.COPILOTE_DEPOT ?? join(homedir(), 'ai-ready-depot')
const CONFIG = JSON.parse(readFileSync('config/copilote-maj.json', 'utf8')) as { domaines_mails: string[]; jours_conservation_eml: number; mails_max: number; premier_jour_mails: string; age_max_exports_heures: number }
const BASE = process.env.COPILOTE_DB ?? 'data/copilote.sqlite'
const KB = process.env.KB_DB ?? 'data/kb.sqlite'
const aujourdhui = new Date().toLocaleDateString('sv-SE')

const lignes: string[] = []
const dire = (s: string) => { lignes.push(s); console.log(s) }
const echecs: string[] = []

function prive(dir: string) { mkdirSync(dir, { recursive: true, mode: 0o700 }); return dir }

/** Copie cohérente d'une base SQLite (même en cours d'usage). */
function copier(source: string, cible: string) {
  const tmp = `${cible}.tmp`
  rmSync(tmp, { force: true })
  const db = new DatabaseSync(source)
  try { db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`) }
  finally { db.close() }
  chmodSync(tmp, 0o600)
  renameSync(tmp, cible)
}

const bilan = (r: IngestReport) => `${r.added} ajoutés, ${r.replaced} mis à jour, ${r.unchanged} inchangés, ${r.failed.length} en échec`

async function etape(nom: string, f: () => Promise<string> | string) {
  try { dire(`✓ ${nom} : ${await f()}`) }
  catch (e) { echecs.push(nom); dire(`✗ ${nom} : ${(e as Error).message.split('\n')[0].slice(0, 700)}`) }
}

/** Télécharge en .eml les mails professionnels reçus ou envoyés depuis `depuis`. Lecture seule. */
async function telechargerMails(dossier: string, depuis: string) {
  const { api } = await import('../pilote-modeles/src/google.mjs')
  const G = 'gmail.googleapis.com/gmail/v1/users/me/messages'
  const lire = (chemin: string) => reessayer(() => api(chemin) as Promise<unknown>)
  const q = encodeURIComponent(`after:${depuis.replace(/-/g, '/')} -in:chats -in:drafts`)
  const ids: string[] = []
  let page = ''
  do {
    const r = await lire(`${G}?q=${q}&maxResults=500${page ? `&pageToken=${page}` : ''}`) as { messages?: { id: string }[]; nextPageToken?: string }
    ids.push(...(r.messages ?? []).map(m => m.id))
    page = r.nextPageToken ?? ''
  } while (page && ids.length < CONFIG.mails_max)

  let gardes = 0, ecartes = 0, deja = 0
  const illisibles: string[] = []
  for (const id of ids.slice(0, CONFIG.mails_max)) {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) continue
    const fichier = join(dossier, `${id}.eml`)
    if (existsSync(fichier)) { deja++; continue }
    let appel = 'en-têtes'
    try {
      const meta = await lire(`${G}/${id}?format=metadata&metadataHeaders=From`) as { payload?: { headers?: { name: string; value: string }[] } }
      const from = meta.payload?.headers?.find(h => h.name.toLowerCase() === 'from')?.value ?? ''
      if (!mailProfessionnel(from, CONFIG.domaines_mails)) { ecartes++; continue }
      appel = 'contenu'
      const brut = await lire(`${G}/${id}?format=raw`) as { raw: string }
      writeFileSync(fichier, Buffer.from(brut.raw, 'base64url'), { mode: 0o600 })
      gardes++
    } catch (e) {
      // Un message illisible ne bloque pas le lot. Un refus d'accès, lui, arrête tout.
      if (/jeton|Google 40[13]/i.test((e as Error).message)) throw e
      illisibles.push(`${id} (${appel} : ${(e as Error).message.slice(0, 60)})`)
      if (illisibles.length > 20) throw new Error(`lecture Gmail interrompue après ${illisibles.length} échecs, dernier : ${illisibles.at(-1)}`)
    }
  }
  const tronque = Boolean(page) || ids.length > CONFIG.mails_max
  return { resume: `${ids.length} trouvés : ${gardes} téléchargés, ${deja} déjà là, ${ecartes} écartés (expéditeur hors domaines professionnels), ${illisibles.length} illisibles`, tronque, illisibles }
}

function purgerEml(dossier: string) {
  const limite = Date.now() - CONFIG.jours_conservation_eml * 86_400_000
  for (const n of readdirSync(dossier)) if (n.endsWith('.eml') && statSync(join(dossier, n)).mtimeMs < limite) rmSync(join(dossier, n))
}

const HISTORIQUE = join(DEPOT, 'historique.jsonl')
const lireHistorique = (): Passage[] => (existsSync(HISTORIQUE) ? readFileSync(HISTORIQUE, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Passage) : [])

async function main() {
  if (argv.includes('--bilan')) {
    const b = bilanSemaine(lireHistorique())
    b.lignes.forEach(l => console.log(l))
    if (b.probleme) process.exitCode = 1
    return
  }
  prive(DEPOT)
  const entrant = prive(join(DEPOT, 'entrant')), suivi = prive(join(DEPOT, 'suivi'))
  const sauvegardes = prive(join(DEPOT, essai ? 'essai' : 'sauvegardes'))
  const verrou = join(DEPOT, 'maj.verrou')
  if (existsSync(verrou) && Date.now() - statSync(verrou).mtimeMs < 30 * 60_000) throw new Error('une mise à jour est déjà en cours')
  writeFileSync(verrou, String(process.pid), { mode: 0o600 })

  try {
    if (!existsSync(BASE)) throw new Error(`base Copilote introuvable : ${BASE}`)
    // Sauvegarde d'abord. En essai, tout le reste se fait sur ces copies.
    const copieBase = join(sauvegardes, 'copilote.sqlite'), copieKb = join(sauvegardes, 'kb.sqlite')
    // Connexions à part : openStore et openDb gardent la leur et la rendraient après sa fermeture.
    copier(BASE, copieBase)
    if (existsSync(KB)) copier(KB, copieKb)
    dire(`Mise à jour du ${aujourdhui}${essai ? ' (ESSAI sur des copies)' : ''}. Sauvegarde : ${sauvegardes}`)

    const db: Store = openStore(essai ? copieBase : BASE)
    const cheminKb = essai ? copieKb : KB
    const avant = compter(db)

    const etatFichier = join(DEPOT, 'etat.json')
    const etat = existsSync(etatFichier) ? JSON.parse(readFileSync(etatFichier, 'utf8')) as { mails_jusqu_au?: string } : {}
    if (!argv.includes('--sans-mails')) await etape('Mails', async () => {
      const dossier = prive(join(DEPOT, essai ? 'essai/mails' : 'mails'))
      // Deux jours de recouvrement : un mail arrivé tard n'est pas perdu, les doublons sont ignorés.
      const depuis = opt('--depuis') ?? (etat.mails_jusqu_au ? new Date(Date.parse(etat.mails_jusqu_au) - 2 * 86_400_000).toISOString().slice(0, 10) : CONFIG.premier_jour_mails)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(depuis)) throw new Error(`date invalide : ${depuis}`)
      const t = await telechargerMails(dossier, depuis)
      let lu: { inserted: number }
      try {
        const kb = openDb(cheminKb)
        const ouverte = (kb.prepare('PRAGMA database_list').all() as { file: string }[])[0].file
        if (realpathSync(ouverte) !== realpathSync(cheminKb)) throw new Error(`mauvaise base ouverte : ${ouverte}`)
        lu = await ingestEmlDir(kb, dossier)
        unifyExchangeAddresses(kb)
        buildThreads(kb)
      } finally { closeDb() }
      const fils = importEmailKb(db, cheminKb)
      purgerEml(dossier)
      if (t.tronque) throw new Error(`plus de ${CONFIG.mails_max} mails depuis le ${depuis} : lecture incomplète, relancer avec un --depuis plus récent (${t.resume})`)
      const resume = `depuis le ${depuis} : ${t.resume} ; ${lu.inserted} nouveaux messages ; fils : ${fils.added} ajoutés, ${fils.replaced} mis à jour`
      // Date non avancée : les messages illisibles seront retentés au prochain passage.
      if (t.illisibles.length) throw new Error(`${resume}. Illisibles : ${t.illisibles.slice(0, 5).join(' ; ')}`)
      if (!essai) writeFileSync(etatFichier, JSON.stringify({ mails_jusqu_au: aujourdhui }), { mode: 0o600 })
      return resume
    })

    await etape('Suivi (agents)', () => {
      const r = ingererSuivi(db, suivi)
      if (r.failed.length) throw new Error(bilan(r))
      const perimes = exportsPerimes(suivi, CONFIG.age_max_exports_heures)
      if (perimes.length) throw new Error(`exports absents ou vieux de plus de ${CONFIG.age_max_exports_heures} h : ${perimes.join(', ')} (${bilan(r)})`)
      return bilan(r)
    })

    await etape('Résumés de conversation', () => {
      const racine = join(homedir(), 'Library/CloudStorage')
      const dossier = process.env.COPILOTE_CONVERSATIONS ?? (existsSync(racine) ? readdirSync(racine).filter(n => n.startsWith('GoogleDrive-')).map(n => join(racine, n, 'My Drive/Observateur · conversations')).find(existsSync) : undefined)
      if (!dossier) throw new Error('dossier Drive « Observateur · conversations » introuvable')
      const r = ingererConversations(db, dossier)
      if (r.failed.length) throw new Error(bilan(r))
      return bilan(r)
    })

    await etape('Documents déposés', async () => {
      const r = await ingestPaths(db, [entrant])
      if (r.failed.length) throw new Error(`${bilan(r)} : ${r.failed.map(f => f.path.split('/').at(-1)).join(', ')}`)
      return bilan(r)
    })

    const apres = compter(db)
    db.close()
    dire(`Contrôle : sources ${avant.sources} → ${apres.sources} ; passages ${avant.passages} → ${apres.passages}`)
    const a = alerte(avant, apres)
    if (a) { echecs.push('Contrôle'); dire(`✗ ALERTE : ${a}. La copie d'avant la mise à jour est dans ${sauvegardes}.`) }
    if (!essai) appendFileSync(HISTORIQUE, JSON.stringify({ quand: new Date().toISOString(), avant, apres, echecs } satisfies Passage) + '\n', { mode: 0o600 })
    dire(echecs.length ? `TERMINÉ AVEC ÉCHEC : ${echecs.join(', ')}` : 'TERMINÉ : tout est passé')
  } catch (e) {
    // Un arrêt en cours de route compte aussi dans le bilan de la semaine.
    if (!essai) appendFileSync(HISTORIQUE, JSON.stringify({ quand: new Date().toISOString(), echecs: [`arrêt : ${(e as Error).message.slice(0, 120)}`] } satisfies Passage) + '\n', { mode: 0o600 })
    dire(`✗ Arrêt : ${(e as Error).message.slice(0, 300)}`)
    process.exitCode = 1
  } finally {
    rmSync(verrou, { force: true })
    writeFileSync(join(prive(join(DEPOT, 'rapports')), `maj-${aujourdhui}${essai ? '-essai' : ''}.txt`), lignes.join('\n') + '\n', { mode: 0o600 })
  }
  if (echecs.length) process.exitCode = 1
}

main().catch(e => { console.error(`✗ ${(e as Error).message}`); process.exitCode = 1 })
