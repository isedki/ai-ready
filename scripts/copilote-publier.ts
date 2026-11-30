/**
 * Publie la base documentaire pour les agents du cloud.
 *
 *   npm run copilote:publier                 copie cohérente de data/copilote.sqlite, compressée,
 *                                            déposée dans « Phénix · Copilote index » du Drive synchronisé
 *   npm run copilote:publier -- --essai      fabrique la copie dans un dossier temporaire, sans toucher au Drive
 *
 * Écrit aussi copilote-index.json (date, nombre de sources, de fils, de pièces jointes, de passages,
 * empreinte) : un agent qui restaure la base vérifie ainsi qu'elle est du jour et complète.
 * La base de travail n'est jamais modifiée.
 */
import { createHash }                                  from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir }                             from 'node:os'
import { join }                                        from 'node:path'
import { DatabaseSync }                                from 'node:sqlite'
import { gzipSync }                                    from 'node:zlib'

const essai = process.argv.includes('--essai')
const BASE = process.env.COPILOTE_DB ?? 'data/copilote.sqlite'
const NOM_DOSSIER = 'Phénix · Copilote index'

/** Le dossier Drive synchronisé sur le Mac (Google Drive pour ordinateur), ou COPILOTE_PUBLIER_DANS. */
export function dossierDrive(): string | null {
  if (process.env.COPILOTE_PUBLIER_DANS) return process.env.COPILOTE_PUBLIER_DANS
  const racine = join(homedir(), 'Library', 'CloudStorage')
  if (!existsSync(racine)) return null
  for (const compte of readdirSync(racine).filter(n => n.startsWith('GoogleDrive-'))) {
    for (const mon of ['My Drive', 'Mon Drive']) {
      const d = join(racine, compte, mon, NOM_DOSSIER)
      if (existsSync(d)) return d
    }
  }
  return null
}

/** Comptes qui permettent à un agent de vérifier que la base restaurée est la bonne. */
export function inventaire(db: DatabaseSync) {
  const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n
  return {
    sources: n('SELECT COUNT(*) n FROM sources'),
    fils_mails: n("SELECT COUNT(*) n FROM sources WHERE uri LIKE 'kb-thread:%'"),
    pieces_jointes_et_documents: n("SELECT COUNT(*) n FROM sources WHERE uri NOT LIKE 'kb-thread:%' AND uri NOT LIKE 'pack:%'"),
    fiches: n("SELECT COUNT(*) n FROM sources WHERE uri LIKE 'pack:%'"),
    passages: n('SELECT COUNT(*) n FROM chunks'),
    fils_coupes: n("SELECT COUNT(DISTINCT source_id) n FROM chunks WHERE text LIKE '%characters from the middle of this thread not included%'"),
  }
}

function main() {
  if (!existsSync(BASE)) throw new Error(`Base introuvable : ${BASE}`)
  const dest = essai ? join(tmpdir(), 'copilote-publier-essai') : dossierDrive()
  if (!dest) throw new Error(`Dossier Drive « ${NOM_DOSSIER} » introuvable. Installe Google Drive pour ordinateur, ou indique le dossier avec COPILOTE_PUBLIER_DANS=…`)
  mkdirSync(dest, { recursive: true })

  // Copie cohérente même si la base est en cours d'usage, puis compression.
  const copie = join(tmpdir(), `copilote-publier-${process.pid}.sqlite`)
  rmSync(copie, { force: true })
  const src = new DatabaseSync(BASE, { readOnly: true })
  src.exec(`VACUUM INTO '${copie.replace(/'/g, "''")}'`)
  src.close()
  const db = new DatabaseSync(copie, { readOnly: true })
  const inv = inventaire(db)
  db.close()
  const brut = readFileSync(copie)
  const gz = gzipSync(brut, { level: 9 })
  rmSync(copie, { force: true })

  const index = {
    publie_le: new Date().toISOString(),
    base: 'copilote.sqlite.gz',
    sha256_base: createHash('sha256').update(brut).digest('hex'),
    taille_mo: Math.round(gz.length / 1e5) / 10,
    ...inv,
  }
  // Écriture atomique : le Drive ne synchronise jamais un fichier à moitié écrit.
  const tmpGz = join(dest, '.copilote.sqlite.gz.part'), tmpIdx = join(dest, '.copilote-index.json.part')
  writeFileSync(tmpGz, gz)
  writeFileSync(tmpIdx, JSON.stringify(index, null, 2) + '\n')
  renameSync(tmpGz, join(dest, 'copilote.sqlite.gz'))
  renameSync(tmpIdx, join(dest, 'copilote-index.json'))
  console.log(`Base publiée dans ${dest} : ${index.taille_mo} Mo, ${inv.sources} sources (${inv.fils_mails} fils de mails, ${inv.pieces_jointes_et_documents} pièces jointes et documents), ${inv.passages} passages, ${inv.fils_coupes} fil(s) coupé(s).`)
  if (inv.fils_coupes) console.log('ATTENTION : des fils de mails sont encore coupés ; lancer npm run copilote -- import-kb avant de publier.')
}

if (process.argv[1]?.endsWith('copilote-publier.ts')) main()
