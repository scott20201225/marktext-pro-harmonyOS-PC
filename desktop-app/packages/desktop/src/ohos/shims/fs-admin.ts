import fsPromises from 'fs/promises'

export async function unlink(filePath: string): Promise<void> {
  await fsPromises.unlink(filePath)
}

export async function makeDir(dirPath: string): Promise<void> {
  await fsPromises.mkdir(dirPath, { recursive: true })
}

export async function createFile(filePath: string): Promise<void> {
  await fsPromises.writeFile(filePath, '', 'utf8')
}

export default {
  unlink,
  makeDir,
  createFile
}
