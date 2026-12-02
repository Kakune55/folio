export const parentDirectory = (path: string) => path.split('/').slice(0, -1).join('/')

export function splitExtension(name: string) {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
}

export function copyName(path: string, suffix: '本地副本' | '恢复副本') {
  const [stem, extension] = splitExtension(path.split('/').at(-1) ?? '')
  return `${stem} (${suffix})${extension}`
}

export function availableName(defaultName: string, names: ReadonlySet<string>) {
  const [stem, extension] = splitExtension(defaultName)
  const base = stem.endsWith(')') ? stem.slice(0, -1) : stem
  let name = defaultName
  for (let index = 2; names.has(name); index++) name = `${base}${base === stem ? ` (${index})` : ` ${index})`}${extension}`
  return name
}

export function validFileName(name: string) {
  // 与后端 ValidPath 的单个路径段规则一致。
  return !!name.trim() && !/[/\\:"<>|?*]/u.test(name) && !Array.from(name).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) && !/[. ]$/.test(name) &&
    !/^\.folio(?:$|-tmp-)/i.test(name) && !/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)
}

export async function findAvailableDirectory<T>(directory: string, read: (path: string) => Promise<T>, missing: (error: unknown) => boolean) {
  for (;;) {
    try { return { directory, data: await read(directory) } }
    catch (error) {
      if (!directory || !missing(error)) throw error
      directory = parentDirectory(directory)
    }
  }
}
