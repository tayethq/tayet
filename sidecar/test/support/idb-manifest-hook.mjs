// Substitute only the manifest lookup in the spawned CLI.
import nodeModule, { syncBuiltinESMExports } from 'node:module'

const findPackageJSON = nodeModule.findPackageJSON
nodeModule.findPackageJSON = function (specifier, base) {
  if (specifier === 'node-indexeddb') return process.env.TAYET_TEST_IDB_MANIFEST
  return findPackageJSON(specifier, base)
}
syncBuiltinESMExports()
