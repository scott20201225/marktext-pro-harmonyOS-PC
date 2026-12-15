import { promises } from './fs'

export const {
  constants,
  readFile,
  writeFile,
  appendFile,
  mkdir,
  readdir,
  stat,
  lstat,
  realpath,
  unlink,
  rmdir,
  rm,
  rename,
  copyFile,
  cp,
  mkdtemp,
  chmod,
  access,
  readlink,
  symlink,
  open
} = promises

export default promises
