import { Buffer } from 'node:buffer'
import { Timestamp } from 'firebase-admin/firestore'

const getTypeName = (value: unknown): string => {
  if (value instanceof Timestamp) {
    return 'Timestamp'
  }

  // Masking used to run after normalization had turned a Buffer into a string,
  // and consumer snapshots hold that token.
  if (Buffer.isBuffer(value)) {
    return 'String'
  }

  if (value === null) {
    return 'Null'
  }

  if (Array.isArray(value)) {
    return 'Array'
  }

  switch (typeof value) {
    case 'string':
      return 'String'
    case 'number':
      return 'Number'
    case 'boolean':
      return 'Boolean'
    default:
      return 'Map'
  }
}

export const getTypeToken = (
  value: unknown,
  label?: 'before' | 'after',
): string => {
  const typeName = getTypeName(value)

  return label ? `/${typeName} (${label})/` : `/${typeName}/`
}
