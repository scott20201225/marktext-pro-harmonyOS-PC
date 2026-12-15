export const HKEY = {
  HKEY_CLASSES_ROOT: 'HKEY_CLASSES_ROOT',
  HKEY_CURRENT_USER: 'HKEY_CURRENT_USER',
  HKEY_LOCAL_MACHINE: 'HKEY_LOCAL_MACHINE'
}
export const RegistryValueType = {
  REG_SZ: 'REG_SZ',
  REG_EXPAND_SZ: 'REG_EXPAND_SZ',
  REG_DWORD: 'REG_DWORD'
}
export const enumerateValues = () => []
export default { HKEY, RegistryValueType, enumerateValues }
