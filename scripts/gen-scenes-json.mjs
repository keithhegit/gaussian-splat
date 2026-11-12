// Regenerates public/scenes.json from src/scenes.ts (the source of truth).
//   npm run gen:scenes
// Requires Node >= 22.6 (native TypeScript type stripping) for the `.ts` import below.
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENES } from '../src/scenes.ts';

const out = resolve(dirname(fileURLToPath(import.meta.url)), '../public/scenes.json');
writeFileSync(out, JSON.stringify({ scenes: SCENES }, null, 2) + '\n');
console.log(`wrote ${out} (${SCENES.length} scenes)`);
