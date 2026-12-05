import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { join } from 'node:path'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const maxPageBytes = 4 * 1024 * 1024

export async function readPrivateSheetPage(root: string, snapshotId: string, attemptId: string, page: number, file: { bytes: number; sha256: string }) {
  if (!root || !uuid.test(snapshotId) || !uuid.test(attemptId) || !Number.isSafeInteger(page) || page < 1 || page > 6 ||
      !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > maxPageBytes) return null
  try {
    const handle = await open(join(root, snapshotId, attemptId, page + '.png'), 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size !== file.bytes) return null
      const bytes = await handle.readFile()
      if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) return null
      return bytes
    } finally {
      await handle.close()
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
