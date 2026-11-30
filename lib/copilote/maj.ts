/**
 * Mise à jour du Copilote : briques sans réseau (testées dans maj.test.ts).
 * - synthèses des agents (exports du Suivi, résumés de conversation) → sources de la base ;
 * - filtre des mails : seuls les échanges avec des domaines professionnels sont gardés ;
 * - contrôle avant / après.
 */
import { createHash }                             from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join }                         from 'node:path'
import { redactSecrets }                          from '../kb/clean'
import { chunkSections }                          from './chunk'
import { importPack, type IngestReport }          from './ingest'
import { upsertSource, type Store }               from './store'

/** Collections du Suivi injectées, avec le type affiché dans la recherche. */
export const COLLECTIONS: Record<string, string> = { actions: 'synthese', jour: 'synthese', retours: 'synthese', frictions: 'friction', profil: 'profil' }

/** Seuls les résumés « AAAA-MM-JJ.json » : jamais les messages mot pour mot (« .messages.json »), non masqués. */
export const RESUME_CONVERSATION = /^\d{4}-\d{2}-\d{2}\.json$/

const rapport = (): IngestReport => ({ added: 0, replaced: 0, unchanged: 0, failed: [], chunks: 0 })

export function enTexte(v: unknown, cle = '', niveau = 0): string {
  const marge = '  '.repeat(niveau)
  if (v === null || v === undefined || v === '') return ''
  if (typeof v !== 'object') return `${marge}${cle ? `${cle} : ` : ''}${String(v)}`
  const entrees: [string, unknown][] = Array.isArray(v) ? v.map(x => ['-', x]) : Object.entries(v)
  const corps = entrees.map(([k, x]) => enTexte(x, k, cle ? niveau + 1 : niveau)).filter(Boolean).join('\n')
  if (!corps) return ''
  return cle ? `${marge}${cle} :\n${corps}` : corps
}

const joursDe = (s: string) => s.match(/20\d{2}-\d{2}-\d{2}/g) ?? []

/** Date du contenu : le nom du document s'il est daté, sinon la date la plus récente de ses champs de date. */
export function dateDe(nom: string, doc: Record<string, unknown>): string | null {
  const compact = nom.match(/(20\d{2})(\d{2})(\d{2})/)
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`
  const iso = joursDe(nom)[0]
  if (iso) return iso
  const events = Array.isArray(doc.events) ? (doc.events as { d?: unknown }[]).map(e => e?.d) : []
  const dates = [doc.date, doc.created, doc.closed, ...events].flatMap(x => (typeof x === 'string' ? joursDe(x) : []))
  return dates.sort().at(-1) ?? null
}

export function sourceAgent(db: Store, rep: IngestReport, s: { uri: string; kind: string; titre: string; auteur: string; date: string | null; doc: unknown }) {
  const corps = redactSecrets(enTexte(s.doc))
  if (!corps.trim()) return
  const entete = `Synthèse écrite par des agents (${s.auteur}). Elle peut se tromper : vérifier dans la source avant de citer.`
  const chunks = chunkSections([{ text: `${entete}\n${corps}`, heading: s.titre, locator: s.auteur }])
  const res = upsertSource(db, {
    uri: s.uri, kind: s.kind, title: s.titre, date: s.date, author: s.auteur,
    sha256: createHash('sha256').update(corps).digest('hex'),
  }, chunks)
  rep[res]++
  if (res !== 'unchanged') rep.chunks += chunks.length
}

const lireJson = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>
const jsons = (d: string) => (existsSync(d) ? readdirSync(d).filter(n => n.endsWith('.json')).sort() : [])

/**
 * Exports ArtifactData (out_dir) : <dossier>/<collection>/<id>.json.
 * La collection « kb » contient des packs {chunks:[…]} : mêmes identifiants, donc remplacement.
 */
export function ingererSuivi(db: Store, dossier: string): IngestReport {
  const rep = rapport()
  const cumul = (r: IngestReport) => { rep.added += r.added; rep.replaced += r.replaced; rep.unchanged += r.unchanged; rep.chunks += r.chunks }
  for (const nom of jsons(join(dossier, 'kb'))) {
    const f = join(dossier, 'kb', nom)
    try { cumul(importPack(db, f)) } catch (e) { rep.failed.push({ path: f, error: (e as Error).message }) }
  }
  for (const [collection, kind] of Object.entries(COLLECTIONS)) {
    let noms = jsons(join(dossier, collection))
    if (collection === 'profil') noms = noms.slice(-1)   // seule la dernière version du profil vaut
    for (const nom of noms) {
      const f = join(dossier, collection, nom), id = basename(nom, '.json')
      try {
        const doc = lireJson(f)
        const libelle = typeof doc.title === 'string' ? doc.title : typeof doc.titre === 'string' ? doc.titre : ''
        sourceAgent(db, rep, {
          uri: collection === 'profil' ? 'pack:agent-suivi-profil' : `pack:agent-suivi-${collection}-${id}`,
          kind, doc, date: dateDe(id, doc), auteur: `Suivi, ${collection}`,
          titre: `Suivi · ${collection} · ${id}${libelle ? ` · ${libelle.slice(0, 90)}` : ''}`,
        })
      } catch (e) { rep.failed.push({ path: f, error: (e as Error).message }) }
    }
  }
  return rep
}

/**
 * Collections attendues sans export récent. Les anciens fichiers restent dans le dossier :
 * sans ce contrôle, un export oublié passerait pour une mise à jour « sans changement ».
 */
export function exportsPerimes(dossier: string, heures: number, maintenant = Date.now()): string[] {
  return ['kb', ...Object.keys(COLLECTIONS)].filter(c => {
    const d = join(dossier, c)
    return !jsons(d).some(n => maintenant - statSync(join(d, n)).mtimeMs <= heures * 3_600_000)
  })
}

export type Passage = { quand: string; avant?: Compte; apres?: Compte; echecs: string[] }

/** Bilan des passages réels des 7 derniers jours. `probleme` vrai : à signaler. */
export function bilanSemaine(passages: Passage[], maintenant = Date.now()): { lignes: string[]; probleme: boolean } {
  const semaine = passages.filter(p => maintenant - Date.parse(p.quand) <= 7 * 86_400_000)
  if (!semaine.length) return { lignes: ['Aucune mise à jour réelle sur 7 jours.'], probleme: true }
  const comptes = semaine.filter(p => p.avant && p.apres)   // un passage arrêté en route n'a pas de totaux
  const debut = comptes[0]?.avant, fin = comptes.at(-1)?.apres
  const jours = new Set(semaine.map(p => p.quand.slice(0, 10))).size
  const ratés = semaine.filter(p => p.echecs.length)
  const perte = debut && fin ? alerte(debut, fin) : null
  return {
    probleme: Boolean(perte) || ratés.length > 0,
    lignes: [
      `Bilan sur 7 jours : ${semaine.length} passage(s) sur ${jours} jour(s) ; dernier le ${semaine.at(-1)!.quand.slice(0, 16).replace('T', ' à ')} UTC.`,
      debut && fin ? `Sources ${debut.sources} → ${fin.sources} ; passages ${debut.passages} → ${fin.passages}.` : 'Aucun total : aucun passage n’est allé au bout.',
      ratés.length ? `Passages avec échec : ${ratés.map(p => `${p.quand.slice(0, 10)} (${p.echecs.join(', ')})`).join(' ; ')}.` : 'Aucun passage en échec.',
      ...(perte ? [`ALERTE : ${perte}.`] : []),
    ],
  }
}

export function ingererConversations(db: Store, dossier: string): IngestReport {
  const rep = rapport()
  for (const nom of jsons(dossier).filter(n => RESUME_CONVERSATION.test(n))) {
    const f = join(dossier, nom), jour = nom.slice(0, 10)
    try {
      sourceAgent(db, rep, { uri: `pack:agent-conversations-${jour}`, kind: 'friction', titre: `Conversations et frictions du ${jour}`, auteur: 'résumé du soir', date: jour, doc: lireJson(f) })
    } catch (e) { rep.failed.push({ path: f, error: (e as Error).message }) }
  }
  return rep
}

const adresses = (v: string) => (v.toLowerCase().match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) ?? [])

export const domaineAutorise = (adresse: string, domaines: string[]) => {
  const d = adresse.split('@')[1] ?? ''
  return domaines.some(x => d === x || d.endsWith(`.${x}`))
}

/**
 * Un mail est gardé si son expéditeur est d'un domaine professionnel. Un mail venant d'ailleurs
 * (adresse personnelle, lettre d'information) est écarté même s'il est adressé au travail.
 */
export function mailProfessionnel(from: string, domaines: string[]): boolean {
  const a = adresses(from)
  return a.length > 0 && domaineAutorise(a.at(-1)!, domaines)
}

/**
 * Reprend une lecture refusée par une panne du serveur (5xx) ou du réseau. Les autres refus
 * (jeton, droits, 404) remontent tout de suite ; les quotas sont déjà repris par google.mjs.
 */
export async function reessayer<T>(f: () => Promise<T>, attentes: number[] = [1000, 4000, 10000]): Promise<T> {
  for (let essai = 0; ; essai++) {
    try { return await f() }
    catch (e) {
      if (essai >= attentes.length || !/^Google 5\d\d\b|fetch failed|ECONNRESET|ETIMEDOUT/.test((e as Error).message)) throw e
      await new Promise(ok => setTimeout(ok, attentes[essai]))
    }
  }
}

export type Compte = { sources: number; passages: number }

export function compter(db: Store): Compte {
  const n = (t: string) => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n
  return { sources: n('sources'), passages: n('chunks') }
}

/** Alerte si la base a perdu des sources ou plus de 2 % de ses passages. */
export function alerte(avant: Compte, apres: Compte): string | null {
  if (apres.sources < avant.sources) return `la base a perdu ${avant.sources - apres.sources} source(s)`
  if (apres.passages < avant.passages * 0.98) return `la base a perdu ${avant.passages - apres.passages} passages`
  return null
}
