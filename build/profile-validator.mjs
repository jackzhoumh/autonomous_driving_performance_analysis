import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import Ajv from 'ajv';
import standaloneCode from 'ajv/dist/standalone/index.js';

export async function generateProfileValidator() {
  const schema = new URL('../analyzer/common/profile-structure.schema.json', import.meta.url);
  const output = new URL('../analyzer/common/profile-structure.generated.mjs', import.meta.url);
  const ajv = new Ajv({code:{source:true, esm:true, lines:true}});
  const validate = ajv.compile(JSON.parse(await fs.readFile(schema, 'utf8')));
  const code = '// Generated from profile-structure.schema.json by build/profile-validator.mjs.\n' +
      standaloneCode(ajv, validate);
  if (await fs.readFile(output, 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
  }) !== code) await fs.writeFile(output, code);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await generateProfileValidator();
}
