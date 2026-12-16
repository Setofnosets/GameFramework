/**
 * Main Character Registry for Aethelis.
 * To add a new Main Character:
 *   1. Create cartridges/aethelis/characters/<id>.mjs exporting the character object.
 *   2. Import and add it to CHARACTERS below.
 *   3. Run: node cartridges/aethelis/build.mjs
 */

import { vixxy } from './vixxy.mjs';
import { yukari } from './yukari.mjs';
import { keros } from './keros.mjs';
import { sera } from './sera.mjs';

export const CHARACTERS = [vixxy, yukari, keros, sera];
