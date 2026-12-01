import { getTypeToken } from './getTypeToken.js'
import { readPath } from './readPath.js'
import { writePath } from './writePath.js'

// Each mask entry is a dotted field path, as in a Firestore `update()`.
export const maskProps = <T>(
  a: T,
  collection: string,
  maskKeys: Partial<Record<string, readonly string[]>>,
): T => {
  if (typeof a !== 'object' || Array.isArray(a) || a === null) {
    return a
  }

  const keys = maskKeys[collection]

  if (keys) {
    const obj = a as Record<string, unknown>

    for (const key of keys) {
      const value = readPath(obj, key)

      if (value === undefined) {
        continue
      }

      writePath(obj, key, getTypeToken(value))
    }
  }

  return a
}
