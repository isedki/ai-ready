import { createHash }                          from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, resolve }     from 'node:path'
import { DatabaseSync }                        from 'node:sqlite'
import { redactSecrets }                       from '../kb/clean'
import { chunkSections }                       from './chunk'
import { loadFile, SUPPORTED }                 from './loaders'
import { removeSource, upsertSource, type Store } from './store'

export type IngestReport = { added: number; replaced: number; unchanged: number; failed: { path: string; error: string }[]; chunks: number }

const empty = (): IngestReport => ({ added: 0, replaced: 0, unchanged: 0, failed: [], chunks: 0 })

function* files(path: string): Generator<string> {
  const st = statSync(path)
  if (st.isFile()) { yield path; return }
  for (const name of readdirSync(path).sort()) {
    if (name.startsWith('.') || name.startsWith('~$')) continue   // hidden files, Office lock files
    const p = join(path, name)
    if (statSync(p).isDirectory()) yield* files(p)
    else if (SUPPORTED.includes(extname(name).toLowerCase())) yield p
  }
}

/**
 * Ingest files or folders (recursively). The uri is the absolute path, so a file that
 * is edited and dropped again replaces its old passages; an unchanged file is skipped.
 */
export async function ingestPaths(db: Store, paths: string[], opts: { kind?: string; sensitivity?: string; log?: (s: string) => void } = {}): Promise<IngestReport> {
  const rep = empty()
  for (const root of paths) {
    for (const file of files(root)) {
      if (extname(file).toLowerCase() === '.json') {
        const r = importPack(db, file)
        rep.added += r.added; rep.replaced += r.replaced; rep.unchanged += r.unchanged; rep.chunks += r.chunks
        continue
      }
      try {
        const doc = await loadFile(file, opts.kind)
        const chunks = chunkSections(doc.sections)
        if (!chunks.length) { rep.failed.push({ path: file, error: 'aucun texte lisible (document scanné ?)' }); continue }
        const res = upsertSource(db, {
          uri: resolve(file), kind: doc.kind, title: doc.title, version: doc.version, date: doc.date,
          author: doc.author, sha256: doc.sha256, sensitivity: opts.sensitivity,
        }, chunks)
        rep[res]++
        if (res !== 'unchanged') rep.chunks += chunks.length
        opts.log?.(`${res === 'unchanged' ? '=' : res === 'added' ? '+' : '~'} ${doc.title}${res === 'unchanged' ? '' : ` (${chunks.length} passages)`}`)
      } catch (err) {
        rep.failed.push({ path: file, error: (err as Error).message })
        opts.log?.(`! ${file}: ${(err as Error).message}`)
      }
    }
  }
  return rep
}

/**
 * Import a JSON pack: {chunks: [{kind, title, source, date, text}]}. This is the format the
 * Claude artifact « Copilote Phénix » keeps in its database, so its base can be moved here.
 */
export function importPack(db: Store, file: string): IngestReport {
  const rep = empty()
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { chunks?: { id?: string; kind?: string; title?: string; source?: string; date?: string; text?: string }[] }
  const list = Array.isArray(raw.chunks) ? raw.chunks : []
  for (const c of list) {
    if (!c.text?.trim()) continue
    const text = redactSecrets(c.text)
    const uri = `pack:${c.id ?? createHash('sha1').update(`${c.title}|${text}`).digest('hex').slice(0, 16)}`
    const res = upsertSource(db, {
      uri, kind: c.kind ?? 'note', title: c.title ?? 'Sans titre', date: c.date || null, author: c.source ?? null,
      sha256: createHash('sha256').update(text).digest('hex'),
    }, [{ text, locator: c.source ?? null }])
    rep[res]++
    if (res !== 'unchanged') rep.chunks++
  }
  return rep
}

/**
 * Import the email threads already cleaned and redacted by the email KB pipeline
 * (npm run kb -- ingest dump.pst → data/kb.sqlite). One source per thread.
 */
export function importEmailKb(db: Store, kbPath = process.env.KB_DB ?? 'data/kb.sqlite', log?: (s: string) => void): IngestReport {
  const rep = empty()
  if (!existsSync(kbPath)) throw new Error(`Base emails introuvable : ${kbPath}. Lance d'abord npm run kb -- ingest <dump.pst>.`)
  const kb = new DatabaseSync(kbPath, { readOnly: true })
  const threads = kb.prepare(`
    SELECT id, subject, participants, first_date, last_date, message_count, text
    FROM threads WHERE status NOT IN ('skipped') AND text IS NOT NULL AND length(text) > 40
  `).all() as { id: string; subject: string; participants: string; first_date: string; last_date: string; message_count: number; text: string }[]
  const hasMessages = (kb.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table' AND name = 'messages'").get() as { n: number }).n > 0
  let rebuilt = 0
  for (const t of threads) {
    const people = (JSON.parse(t.participants || '[]') as { addr: string; name: string }[]).map(p => p.name || p.addr).slice(0, 8).join(', ')
    // threads.text is cut at 40 000 characters for the extraction step; the document base wants the whole thread.
    const full = hasMessages ? fullThreadText(kb, t.id, t.text) : null
    if (full) rebuilt++
    const text = full ?? t.text
    const chunks = chunkSections([{ text, heading: t.subject, locator: `${t.first_date?.slice(0, 10)} → ${t.last_date?.slice(0, 10)}` }])
    const res = upsertSource(db, {
      uri: `kb-thread:${t.id}`, kind: 'email', title: t.subject || '(sans objet)', date: t.last_date?.slice(0, 10) ?? null,
      author: people, sha256: createHash('sha256').update(text).digest('hex'),
    }, chunks)
    rep[res]++
    if (res !== 'unchanged') rep.chunks += chunks.length
  }
  // Threads that the mail base now drops (noise only, or no longer present) leave the document base too.
  const keep = new Set(threads.map(t => `kb-thread:${t.id}`))
  let removed = 0
  for (const s of db.prepare("SELECT id, uri FROM sources WHERE uri LIKE 'kb-thread:%'").all() as { id: number; uri: string }[])
    if (!keep.has(s.uri)) { removeSource(db, s.id); removed++ }
  kb.close()
  log?.(`${threads.length} fils lus dans ${kbPath} (${rebuilt} reconstruits en entier depuis les messages, ${removed} anciens fils retirés)`)
  return rep
}

/**
 * The whole thread rebuilt from its messages: every message body in date order, then every
 * distinct quoted history (an exchange the mailbox owner only saw quoted, e.g. a reply sent to
 * someone else, survives only there). Nothing is cut: the chunker splits long threads.
 * Returns null when the thread has no stored messages (older databases): the caller keeps threads.text.
 */
export function fullThreadText(kb: DatabaseSync, threadId: string, fallbackHeader: string): string | null {
  const msgs = kb.prepare(`
    SELECT date, from_addr, to_addrs, cc_addrs, body_clean, body_quoted, is_noise
    FROM messages WHERE thread_id = ? ORDER BY date
  `).all(threadId) as { date: string | null; from_addr: string; to_addrs: string; cc_addrs: string; body_clean: string | null; body_quoted: string | null; is_noise: number }[]
  if (!msgs.length) return null
  const addrs = (j: string) => { try { return (JSON.parse(j || '[]') as { addr: string }[]).map(a => a.addr).join(', ') } catch { return '' } }
  const blocks: string[] = []
  let i = 0
  for (const m of msgs) {
    if (m.is_noise || !(m.body_clean ?? '').trim()) continue
    const cc = addrs(m.cc_addrs)
    blocks.push(`[${++i}] ${m.date?.slice(0, 16).replace('T', ' ') ?? '?'} | From: ${m.from_addr} | To: ${addrs(m.to_addrs)}${cc ? ` | Cc: ${cc}` : ''}\n${m.body_clean!.trim()}`)
  }
  // Keep each quoted history unless a longer one already contains it (a later reply quotes the earlier ones).
  const quoted = msgs.map(m => ({ date: m.date, q: (m.body_quoted ?? '').trim() }))
    .filter(x => x.q.length > 80).map(x => ({ ...x, n: x.q.replace(/\s+/g, ' ') }))
  const kept = quoted.filter((x, i) => !quoted.some((y, j) => j !== i && y.n.length >= x.n.length && y.n.includes(x.n) && (y.n.length > x.n.length || j < i)))
  for (const x of kept.sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '')))
    blocks.push(`[historique cité dans le message du ${x.date?.slice(0, 10) ?? '?'}]\n${redactSecrets(x.q)}`)
  if (!blocks.length) return null
  const header = fallbackHeader.split('\n\n')[0]   // « Subject: … Participants: … » built by the thread step
  return `${header}\n\n${blocks.join('\n\n')}`
}

/** Remove sources whose file no longer exists (a document deleted from the watched folder). */
export function pruneMissing(db: Store): number {
  const rows = db.prepare("SELECT id, uri FROM sources WHERE uri NOT LIKE 'pack:%' AND uri NOT LIKE 'kb-thread:%'").all() as { id: number; uri: string }[]
  let n = 0
  // Only a file whose folder is still here was deleted. A missing folder means the source was
  // indexed on another machine (or from a temporary folder): keep it rather than lose it.
  for (const r of rows) if (!existsSync(r.uri) && existsSync(dirname(r.uri))) { removeSource(db, r.id); n++ }
  return n
}
