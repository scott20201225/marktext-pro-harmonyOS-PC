export interface IKeyboardLayoutInfo {
  name?: string
  id?: string
  lang?: string
  model?: string
  layout?: string
  variant?: string
}

export interface IKeyMapping {
  value: string
  withShift: string
  withAltGr?: string
  withShiftAltGr?: string
}

export type IKeyboardMapping = Record<string, IKeyMapping>

const US_KEYMAP: IKeyboardMapping = {
  KeyA: { value: 'a', withShift: 'A' },
  KeyB: { value: 'b', withShift: 'B' },
  KeyC: { value: 'c', withShift: 'C' },
  KeyD: { value: 'd', withShift: 'D' },
  KeyE: { value: 'e', withShift: 'E' },
  KeyF: { value: 'f', withShift: 'F' },
  KeyG: { value: 'g', withShift: 'G' },
  KeyH: { value: 'h', withShift: 'H' },
  KeyI: { value: 'i', withShift: 'I' },
  KeyJ: { value: 'j', withShift: 'J' },
  KeyK: { value: 'k', withShift: 'K' },
  KeyL: { value: 'l', withShift: 'L' },
  KeyM: { value: 'm', withShift: 'M' },
  KeyN: { value: 'n', withShift: 'N' },
  KeyO: { value: 'o', withShift: 'O' },
  KeyP: { value: 'p', withShift: 'P' },
  KeyQ: { value: 'q', withShift: 'Q' },
  KeyR: { value: 'r', withShift: 'R' },
  KeyS: { value: 's', withShift: 'S' },
  KeyT: { value: 't', withShift: 'T' },
  KeyU: { value: 'u', withShift: 'U' },
  KeyV: { value: 'v', withShift: 'V' },
  KeyW: { value: 'w', withShift: 'W' },
  KeyX: { value: 'x', withShift: 'X' },
  KeyY: { value: 'y', withShift: 'Y' },
  KeyZ: { value: 'z', withShift: 'Z' },
  Digit0: { value: '0', withShift: ')' },
  Digit1: { value: '1', withShift: '!' },
  Digit2: { value: '2', withShift: '@' },
  Digit3: { value: '3', withShift: '#' },
  Digit4: { value: '4', withShift: '$' },
  Digit5: { value: '5', withShift: '%' },
  Digit6: { value: '6', withShift: '^' },
  Digit7: { value: '7', withShift: '&' },
  Digit8: { value: '8', withShift: '*' },
  Digit9: { value: '9', withShift: '(' },
  Minus: { value: '-', withShift: '_' },
  Equal: { value: '=', withShift: '+' },
  BracketLeft: { value: '[', withShift: '{' },
  BracketRight: { value: ']', withShift: '}' },
  Backslash: { value: '\\', withShift: '|' },
  Semicolon: { value: ';', withShift: ':' },
  Quote: { value: "'", withShift: '"' },
  Backquote: { value: '`', withShift: '~' },
  Comma: { value: ',', withShift: '<' },
  Period: { value: '.', withShift: '>' },
  Slash: { value: '/', withShift: '?' }
}

export function getCurrentKeyboardLayout(): IKeyboardLayoutInfo {
  return { name: 'US', id: 'us', lang: 'en', layout: 'us' }
}

export function getKeyMap(): IKeyboardMapping {
  return US_KEYMAP
}

export function isISOKeyboard(): boolean {
  return false
}

export function onDidChangeKeyboardLayout(_callback: () => void): void {
  // No-op on HarmonyOS
}

export default {
  getCurrentKeyboardLayout,
  getKeyMap,
  isISOKeyboard,
  onDidChangeKeyboardLayout
}
