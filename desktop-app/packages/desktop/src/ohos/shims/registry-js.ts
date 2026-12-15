export const HKEY = {
  HKEY_CLASSES_ROOT: 'HKEY_CLASSES_ROOT',
  HKEY_CURRENT_USER: 'HKEY_CURRENT_USER',
  HKEY_LOCAL_MACHINE: 'HKEY_LOCAL_MACHINE',
  HKEY_USERS: 'HKEY_USERS',
  HKEY_CURRENT_CONFIG: 'HKEY_CURRENT_CONFIG'
}

export function enumerateValues(): Array<never> {
  return []
}

export function enumerateKeys(): Array<never> {
  return []
}

export default { HKEY, enumerateValues, enumerateKeys }
