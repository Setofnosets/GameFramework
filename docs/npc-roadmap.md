# NPC Roadmap — Card Import, Context Casting, Living NPCs, Linked Forms

Status: spec agreed 2026-12-10. Build order: **(1) picker + parser → (2) forms + current layer → (3) injection states + casting director → (4) off-screen life.**

Progress: step 1 done (picker, parser, Library cache, file import). Step 2 done (forms, Library form groups, Clerk `current`/`swapForm` ops, fit-on-swap, NPC Bank Forms & Current State panel). Step 3 done (Pinned/Auto/Off, stub roster, casting director every N turns or on scene change, manual Recast). Step 4 done (Lives off-screen toggle, status + log, batched tick every N turns or X in-world hours, unseen-event reveal, Advance now, per-NPC undo).

Builds on: per-chat NPC Bank (`src/modules/npcs.js`), global Character Library (`src/core/entities/character-library.js`), Clerk delta history/undo, World Progression (`src/modules/world-progression.js`).

---

## 1. Import from SillyTavern

- **Picker** (Combat-Multihog style): lists every saved ST card (avatar + search). Shallow cards are hydrated via `POST /api/characters/get`.
- **Two actions per card:** `Import as is` and `Fit into story`.
- **Destination:** parsed once into the global **Library**, then a copy is added to the current chat's **NPC Bank**. Per-chat changes only touch the chat copy.
- **Legacy import:** paste-JSON box removed. NPC backup/restore = file download/upload. Also accepts `.json` / `.png` ST card files directly.

## 2. Parsing & context injection

### Parsing
1. Local heuristic pass maps `Key: value` lines (Appearance, Gender, Species, Age, Personality, Background…) from **all** card parts — `description`, `personality`, `scenario`, `mes_example`, `first_mes`, `alternate_greetings`, `creator_notes`.
2. One LLM call fills the remaining fields and condenses over-long ones.
3. Raw card text is kept as a source reference (`sourceCard`).

### Extras
- 2–3 example lines kept (`{{char}}`/`{{user}}` resolved); injected only when the NPC is on screen / fully injected.
- Speech patterns distilled into **Voice**.
- New **Notes/Other** field for relevant leftovers; creator meta-commentary dropped.
- Embedded `character_book` → offer merge into the framework lorebook.

### Fit into story
1. Optional steering note ("she's the PC's estranged sister").
2. Adapt setting-specific references to the current world, keeping identity.
3. Generate a story hook: current whereabouts, ties to existing NPCs/factions, current agenda.
4. Editable preview before saving.

### Injection
- Per-NPC tri-state: **Pinned** (always full) / **Auto** (eligible) / **Off**.
- Auto slots filled by the existing TF-IDF scorer, optionally upgraded to an LLM **casting director** that runs every N turns and immediately on scene change (location / present cast); its selection is cached between runs.
- Budget: max full entries (default 3; on-screen NPCs first) + one-line stubs (name, role, one hook) up to a cap (~10).

## 3. Off-screen NPC life

- Trigger: every **N turns** or **X in-world hours**, whichever comes first.
- Scope: NPCs with **Lives off-screen** on and not currently on screen; one batched LLM call updates up to **K** (least recently updated first), aware of each other and of World Progression reports.
- `status`: location, activity, mood/condition, agenda progress (advance / stall / complete → new agenda), short status log.
- Major events (form swap, permanent change) allowed off-screen, flagged `offscreen: true` so the story can reveal them on next appearance.
- Visibility: applied silently; toast + NPC timeline; undo via existing history.

## 4. Linked forms & evolving NPCs

- **One NPC, many forms.** Shared core: identity, history, relationships, status log. Per-form overlay: appearance, personality, alignment, voice, example lines. Only the active form is injected; others as one "can become…" line.
- **Links live in the Library**; importing any card of a group brings the whole group, starting in the chosen form.
- Each link: trigger description, direction (one-way / reversible), mode `as-is` | `fit-to-story` (fit carries chat history: injuries, relationships, memories), opt-in "storyteller may steer toward this".
- Swap triggers: manual button; Clerk detects the trigger in the story.
- **Evolution without forms:** authored base fields stay locked; a **current** layer (outfit, injuries, abilities, alignment, agenda) is edited by the Clerk and overrides base when injected. Each change tagged `temporary` (optional expiry) or `permanent`.

## Cross-cutting

- Each new agent (card parser, casting director, off-screen life) has its own enable toggle and optional SillyTavern connection profile.
- Canon Lock stays enforced (AI cannot change locked facts). No approval gate: alignment-level changes apply silently with undo.
- Existing NPC records migrate automatically: one default form, empty current layer, empty status.
