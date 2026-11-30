import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { backupPath, type BackupLocation, type Database } from '@seotools/db'
import { contentDisposition } from './pages-export'

const isCode = (error: unknown, ...codes: string[]) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  codes.includes(String(error.code))

/**
 * The same bytes, as long as there are exactly `size` of them. A file cut short or grown while it
 * is sent errors the stream, which breaks the connection: the download fails instead of ending as
 * if it were whole.
 */
function exactly(bytes: ReadableStream<Uint8Array>, size: number) {
  let sent = 0
  const wrong = () => new Error('The backup file changed while it was being sent')
  return bytes.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        sent += chunk.byteLength
        if (sent > size) controller.error(wrong())
        else controller.enqueue(chunk)
      },
      flush(controller) {
        if (sent !== size) controller.error(wrong())
      },
    }),
  )
}

/**
 * The response that sends the file of a backup, or `null` when there is nothing to send: an unknown
 * id, a failed attempt, or a file that is gone or is no longer the copy that was verified.
 *
 * The id only looks a record up. The path comes from the backups directory and the recorded name,
 * and only a name a backup can have: nothing from the request reaches the file system.
 */
export async function backupDownload(
  db: Pick<Database, 'backups'>,
  location: BackupLocation | null,
  id: string,
): Promise<Response | null> {
  if (!location) return null
  const backup = await db.backups.get(id)
  if (!backup || backup.status !== 'ok' || backup.fileName === null) return null
  const path = backupPath(location.directory, backup.fileName)
  if (!path) return null

  let file
  try {
    // Never through a link: only a file that is really in the directory is sent.
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (isCode(error, 'ENOENT', 'ELOOP')) return null
    throw error
  }
  // Measured on the open file, which is the one sent even if it is pruned meanwhile.
  const stats = await file.stat()
  if (!stats.isFile() || stats.size !== backup.size) {
    await file.close()
    return null
  }
  const bytes = Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>
  return new Response(exactly(bytes, stats.size), {
    headers: {
      'Content-Type': 'application/octet-stream',
      // Next removes it from what a route answers and sends the body in chunks, which is why
      // `exactly` guards the size.
      'Content-Length': String(stats.size),
      'Content-Disposition': contentDisposition(backup.fileName),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
