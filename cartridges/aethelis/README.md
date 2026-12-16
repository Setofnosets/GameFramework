# Aethelis — Modular Narrator Card, Lorebook & Path Cartridge

## Installing in SillyTavern + GameFramework
1. Import `examples/aethelis.lorebook.json` into SillyTavern's World Info and keep its name as **`Aethelis Lorebook`** (it is linked automatically via `data.extensions.world` on the card and indexed read-only by GameFramework's Lorebook Agent).
2. Import `examples/aethelis.card.json` as a Character Card (`Aethelis — Realms of Growth`). Choose one of the 4 greetings (Reincarnation, Classmate Transport with Sera Vance, Native Resident, or Custom).
3. Open the chat, go to **GameFramework Settings → Game Cartridges**, upload `examples/aethelis.cartridge.json`, and click **Import**.
4. Ensure function/tool calling is enabled in SillyTavern so the narrator can call `Script_Aethelis` mid-turn.

## Adding a New Main Character (2 Steps)
1. Create `cartridges/aethelis/characters/<id>.mjs` following the schema in `vixxy.mjs` or `sera.mjs` (`id`, `name`, `startNode`, `initialStats`, `uniqueStats`, `counters`, `nodes`, `transitions`).
2. Import and append it to `CHARACTERS` in `cartridges/aethelis/characters/index.mjs`.
3. Rebuild and validate all graphs, deliverables, and the Mermaid diagram:
   ```powershell
   node cartridges/aethelis/build.mjs
   ```
4. Run the test suite:
   ```powershell
   npx vitest run tests/aethelis-script.test.js
   ```
