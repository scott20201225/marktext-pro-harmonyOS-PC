export async function getFonts(): Promise<string[]> {
  return [
    'HarmonyOS Sans',
    'HarmonyOS Sans SC',
    'HarmonyOS Sans TC',
    'HarmonyOS Sans Naskh Arabic',
    'Noto Sans CJK SC',
    'Noto Serif CJK SC',
    'DejaVu Sans Mono',
    'Open Sans',
    'monospace',
    'sans-serif',
    'serif'
  ]
}

export default { getFonts }
