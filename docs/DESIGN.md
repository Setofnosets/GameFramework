# GameFramework — Master Design Specification

> Living architecture and feature specification for **GameFramework**, a personal, modular SillyTavern extension unifying the best patterns from **Combat-Multihog** (including PRs #1–#29), **Megumin-Suite (v11.5)**, and **MVU (`MVU_Game_Maker` / `mvu-helper`)**, plus net-new capabilities.

---

## 1. Core Architectural Pillars

1. **Zero-Clutter Main Narrator**: The main story LLM **never** emits state or tracker blocks. It writes pure prose (plus optional native tool calls such as `RollTheDice`, `Start*Combat`, `Script_<Name>`, `CreateAreaMap`, and optional inline `<choices>` CYOA stripped from outgoing prompt history after `T-4` turns).
2. **Pure Event-Sourced, Swipe-Safe JSON Store**:
   - Single source of truth is a structured JSON state tree with typed module schemas and RFC-6902 **JSONPatch** mutations (eliminating plain-text `[TAG]` regex parsing).
   - Every non-user message is stamped with `(gf_uid, gf_seq)` across `msg.extra` and every `msg.swipe_info[i].extra`.
   - `currentState = checkpoint.modules[mid] + replay(activeEntries(mid) in seq order)`.
   - Swiping, regenerating, editing, and rewinding roll back and reapply cleanly; deleting old messages for cleanup marks entries `orphan: true` to preserve story state; compaction folds old entries beyond `journalDepth` into checkpoints with optional `.json.gz` file offload.
   - Epoch-based chat commit guards (`createChatCommitGuard`) prevent late async completions from corrupting another chat even across `A → B → A` round trips.
3. **Strict Two-Zone Prompt-Cache Architecture**:
   - **Preset-agnostic core** that works cleanly with any SillyTavern preset or large narrator card.
   - **Static Zone** (pinned after leading system prompt): Enabled module narration rules, opt-in Story Config / Writing Style / Anti-Slop Ban List / Rule Add-ons, and active Ruleset rules — stays byte-stable across turns for API prompt caching.
   - **Dynamic Zone** (injected near bottom / before last user message): Compiled compact `<Current_Info>` (`<Known_Names>`, `<World_State>`, `<Author_Notebook>`, `<Bonds>`, `<Custom_Trackers>`, `<Inner_Chatter>`), `<Relevant_NPCs>`, active lore/quests/factions, inline `<CYOA_Instructions>`, and optional Thinking Cap nudge.
4. **Tiered Secondary Worker Architecture**:
   - **Default Fast Worker ("Clerk")**: Serialized queue + `GENERATION_STARTED` / interceptor **Send Guard** (holds next send briefly if a Clerk pass is mid-flight, with AbortController stop/chat-switch cancellation). Batches all enabled lightweight trackers into **one structured JSONPatch call per turn** via direct ST Connection Profile dispatch.
   - **Optional Dedicated Connection Overrides**: Heavyweight / multi-step agents (`Lorebook Agent`, `World Progression`, `Combat AI`, `Script/Ruleset/Theme Wizards`, `Map Architect/Updater/Evolution`, `Image Prompt Gen`) inherit the Default Clerk unless overridden.
5. **Zero-Build Pure Native ESM + Vitest**:
   - Strict separation between `src/core/` + `src/modules/` (100% pure JS, zero SillyTavern/DOM imports, directly testable in Node/Vitest) and `src/host/` + `src/ui/` (thin SillyTavern adapters & UI).

---

## 2. Source-Mapping Matrix

| Subsystem | From Combat-Multihog (incl. PRs #1–#29) | From Megumin-Suite (v11.5) | From MVU (`Game_Maker` / `mvu-helper`) | Net-New in GameFramework |
|---|---|---|---|---|
| **State & History** | Epoch commit guards, `.json.gz` file-backed history, shallow card hydration, chat lifecycle | Event-sourced `(uid, swipe)` journal, checkpoint compaction, orphan vs rewind, `whoIs` entity resolver | Structured `stat_data` JSON, RFC-6902 JSONPatch deltas, schema validation | Unified JSON projection layer eliminating plain-text `[TAG]` regex parsing |
| **Trackers** | 4 clock/calendar formats + clock math, Party & `[BENCH]`/`[UNBENCH]`, Quests + deadlines, XP/Level-up | Rich World State (object-permanent Cast, Outfits, position, condition, carrying, threads, timers, phases), Author's Notebook (prose-verified clues), Bonds (unsent guard), Custom Trackers, Inner Chatter | Schema-defined custom fields & computed formulas | **Deterministic Inventory / Consumables / Economy & Shop Engine** + **Faction / Reputation / Heat Tracker** |
| **NPCs & Lore** | Lorebook Agent (tool loop + Basic mode, campaign books, activation budget), portable NPC Library | Schema-driven 16-field NPC Bank (`whereToFind`, `appearance`, `voice`, `innerCircle`, `canonLock`, `secrets`, `imageTags`), `+`/`-`/`~` updates, per-edit undo, TF-IDF + portraits | — | **Non-Destructive External Lorebook Indexing** (reads/activates large narrator-card lorebooks via overlay chronicle without mutating card books) |
| **Dice & Combat** | Hybrid `RollTheDice` (commit DC before roll) + `[RNG_QUEUE]`, Tactical Grid + Traditional JRPG + opt-in Lewd Combat, Willpower morale, Action Previews, Combat API auto-switch, Compile-Once Skill/Passive Registry | True client-side pre-rolled RNG | Crypto-secure roll pools (`rollPool`) | Rewired directly to JSON store + **Multiattack/APR, Spell Save DC/Saves, Cone/Line AOE, Resource Ledger** + **Full Class Progression & Ruleset Packs** + 3-level Dice Strictness dial |
| **Card Scripting & Custom UI** | Pure `core/` JS Worker + Pyodide WASM Python runner, `TurnLedger`, Script Studio, AI Script Wizard | — | Tier 1 Declarative EventPacks (condition → patch/event rules), declarative Status Menu layouts, sandboxed card GUI | Unified **Two-Tier Card Engine** (Declarative + JS/Pyodide sharing one store/wizard) + **Declarative Native HUD Builder** (+ optional iframe escape hatch) + optional MVU Importer/Coexistence |
| **Writing, Rules & CYOA** | Configurable inline `<choices>` CYOA slot builder (T-4 strip) | Distilled V11 Story Config (15 dials + 5 presets), curated/custom Writing Styles + D/N ratio, Anti-Slop Ban List + scanner, Rule Add-ons, Thinking Cap | — | Cleanly decoupled opt-in writing layer (zero V4–V10 legacy bloat or caret-JB hacks) |
| **UI, Immersion & Tooling** | Floating draggable/resizable HUD, detachable per-module pop-outs, Themes, Scene View, Adventure Companion | Collapsible Present Characters Portrait Bar, unified Settings Modal with Live Token Counter & Per-Tab Scope, Outfit-Aware Auto-Image Gen, non-destructive diff/undo UX | — | **Prompt & Token X-Ray Inspector**, **Smart Context Budgeter**, **One-Click Card Analyzer & Bootstrapper**, opt-in **Per-Reply State Diff/Undo Pill** |

---

## 3. Modularity & Five Starter Blueprints

Every capability is an independent module with explicit dependencies and per-tab `This Character` vs `Global` scope:

- The scope dropdown in the Settings header sets a tab's scope for the open card only (`charTabScopes[charKey]`). `tabScopes` holds the older scopes that were shared by every card; they still apply to a card until it sets its own.
- A card that gets its own settings for a tab starts from the ones in use. A card saved before scopes were per card may hold older settings for the tab, so Settings asks which to use.
- The Export / Import Hub saves imported settings to the open card or group, which gets its own settings for those tabs; Global and other cards stay as they are. With no card open, imports go to Global. Import code writes through `applyImport` in `src/host/storage.js`, not `updateScopedConfig`.
- "Also use the portrait for appearance" (NPC card import, Character Creator, Character Library, narrative card) is off by default. `src/host/portrait-look.js` makes one separate vision call that blends the picture into the written appearance, and every later step works from that text. Written facts win, and a failed read keeps the text and says why. It uses the Portrait Reader worker profile, then the caller's own; only Chat Completion profiles can take pictures.

1. **Lite RP / Slice of Life**: World State (Time, Location, Outfits, Cast) + Bonds + Unified NPC Registry + Present Cast Bar + Opt-in Writing/Story Config. *(Dice: Off; Budget: ~800 tokens)*
2. **Narrative Adventure**: Lite RP + Author's Notebook + Quests & Deadlines + Factions + Inline CYOA + Lorebook Agent + World Progression. *(Dice: Dramatic Only; Budget: ~1,600 tokens)*
3. **Full Tabletop RPG**: Everything in Narrative Adventure + RPG Sheet/Party/Benched + Inventory/Economy/Shop + Full Classes & Ruleset Pack + Skill/Passive Registry + Tactical/Traditional (and optional Lewd) Combat. *(Dice: Full Tabletop Hybrid; Budget: ~2,600 tokens)*
4. **Narrator Card Companion**: World State + Outfits + NPC Registry + Non-Destructive External Lorebook Indexer + Factions + World Progression + Smart Context Budgeter + optional Dice/Quests. *(Budget: ~1,800 tokens)*
5. **Scripted / MVU-Style Game**: Core JSON Store + Two-Tier Card Engine (Declarative EventPacks + JS/Pyodide Scripts) + Declarative Custom HUD (+ optional iframe) + optional World/NPC/Inventory modules + MVU Importer/Coexistence mode. *(Budget: ~2,000 tokens)*

---

## 4. Directory Layout

```text
GameFramework/
├── manifest.json
├── index.js
├── style.css
├── package.json
├── vitest.config.js
├── docs/
│   └── DESIGN.md
├── src/
│   ├── core/          # 100% pure JS — ZERO SillyTavern/DOM imports
│   │   ├── store/     # json-patch.js, store.js
│   │   ├── entities/  # names.js (whoIs, namedIn, knownNameList)
│   │   ├── time/      # clock.js (4 formats + elapsed-time math)
│   │   ├── config/    # blueprints.js (module catalog, 5 blueprints, per-tab scope)
│   │   └── prompt/    # budgeter.js, composer.js, cyoa.js
│   ├── modules/       # Pure reducers, schemas, Clerk specs & prompt projections
│   │   ├── world.js
│   │   ├── notebook.js
│   │   ├── bonds.js
│   │   ├── npcs.js
│   │   ├── custom-trackers.js
│   │   ├── chatter.js
│   │   ├── writing-craft.js
│   │   └── clerk-protocol.js
│   ├── host/          # SillyTavern adapters
│   │   ├── st.js
│   │   ├── pass-affinity.js
│   │   ├── storage.js
│   │   ├── clerk.js
│   │   └── lifecycle.js
│   └── ui/            # Modular UI components
│       ├── themes.js
│       ├── hud.js
│       ├── present-bar.js
│       ├── reply-pill.js
│       ├── cyoa-ui.js
│       └── settings-modal.js
└── tests/             # Vitest test suite
```

---

## 5. Phased Vertical Roadmap

- **Phase 1 (Core Spine & Lite/Narrative RP)**: Event-sourced swipe-safe JSON store, Two-Zone Prompt Composer + Prompt & Token X-Ray + Smart Context Budgeter, Default Fast Clerk (batched JSONPatch + Send Guard + epoch guards), World State (Outfits/Time/Cast/`whoIs`), Author's Notebook (prose-verified clues), Bonds (unsent guard), Unified 16-field NPC Registry, Custom Trackers, Inner Chatter, Inline CYOA (`T-4` strip), Opt-in Writing Craft / Story Config / Ban List / Thinking Cap, Floating HUD + Dock + Detachable Pop-Outs + Present Cast Bar + Settings Modal (Per-Tab Scope + Live Token Counter) + Reply Diff/Undo Pill + Card Analyzer & Bootstrapper.
- **Phase 2 (Lorebook Agent, Living World, Economy, RPG, Classes & Combat)**: Non-destructive Lorebook Agent, Faction/Reputation/Heat Tracker, Clock-Driven World Progression, RPG Sheet/Party/Benched, Quests & Deadlines, Deterministic Inventory/Consumables/Economy/Shop, Hybrid Dice RNG (3-level Strictness dial), Full Class System & Ruleset Packs, Compile-Once Skill/Passive Registry, Tactical + Traditional + opt-in Lewd Combat (with Multiattack/APR, Spell Save DC & Saving Throws, Cone/Line AOE, Resource Ledger).
- **Phase 3 (Unified MVU-Inspired Scripting Engine & Custom Card HUDs)**: Tier 1 Declarative Schemas/Formulas/EventPacks, Tier 2 Sandboxed JS Worker + Pyodide WASM Python Runner + `TurnLedger` + Script Studio + AI Script Wizard, Declarative JSON HUD Layout Builder (+ optional iframe), optional MVU Card Importer/Coexistence.
- **Phase 4 (Spatial Mapping, Visuals & Companion)**: Dungeon Reality / Map Architect / Map Updater / Map Evolution, Outfit-Aware Portraits & Auto-Image Gen + Scene View, Adventure Companion OOC sidecar.

---

## 6. Refinement 1: Dynamic Class System, Schema-Driven Custom RPG Systems, Multihog Sheet Alignment & Combat PR #34/#35

1. **Schema-Driven Customizable RPG System Builder (`RpgSystemSchema`)**:
   - 5 cloneable starter templates: **D&D / Pathfinder-Lite**, **Classic JRPG** (`STR/AGI/VIT/INT/WIS/CHA/LUK`), **Narrative Lite**, **Sci-Fi / Cyberpunk**, and **Cultivation / Xianxia**, plus **Blank Custom** and **AI Ruleset Generator**.
   - Arbitrary custom Attributes, 5 Modifier Modes (`d20`, `direct`, `percentile`, `none`, `custom` zero-`eval` formula), Combat Role Bindings (`meleeStat`, `rangedStat`, `defenseStat`, `casterStat`, `hpStat`, `willpowerStat`), Custom Saves, Derived Sheet Formulas (`evaluateFormula`), and 10 Toggleable Sheet Sections.
2. **Full Multihog-Aligned RPG Sheet (PC & Party)**:
   - Complete structured JSON fields for both PC and active `[PARTY]` companions: HP/Willpower/Custom Pools/HD/XP, Combat (`BAB`, `Melee`/`Ranged` APR & iterative bonuses, `Base`/`Total AC`), Gear, Proficiencies, Attributes+Mods, Saves, Skills, Traits, Categorized Abilities (`Passive`/`Active`/`Utility`/`Noncombat`/`Capstone`), Cantrips + Leveled Spell Slots, and Timed Statuses.
3. **Full Reworked Dynamic Class System Port**:
   - 5 Mastery Tiers (`Novice 0–24` → `Mastered 100`), optional Capstone Gate (`99/100`), Dual-Track Mastery Ticks (narrative + combat tier + class-skill uses + level-up), Permanent Capstones + Shelved Skills auto-synced to `rpgSheet`, Bounded Accuracy caps (`+2` save / `+3` skill), Forced Class Arcs + Escape Hybrids, Living Roster (`promotions`/`hybrids`/`discoverables`), Pinned Ambition Checklists, Transition Gating + Sandbox Bypass, Hybrid Event Capture (batched Clerk JSON + opt-in 13 inline `*(Class ...)*` narrator annotations), Schema-Aware AI Compilers + Multi-Select Lorebook Broad Discovery, Narrative Toasts, Class Codex Modal, and Standalone Draggable Floating Class Mini-Widget.
4. **Combat Participation & Defeat Aftermath (PR #34 & PR #35)**:
   - Observer Mode (`Stand Back / Observe` ↔ `Join Fight` + AI ally auto-control), Voluntary Surrender, Switch Sides/Defection, `hasFightingPlayer` Defeat Aftermath guard, and resolved-enemy exclusion.
   - **Skill checks** (`core/rulesets/skill-check.js`): the AI names a skill and the code adds its bonus from the sheet, for dice and `ResolveNarrativeBranch` alike. With Decisions on, the model judges the difficulty, and the check tilts the branch odds as much as the same d20 roll would. CYOA choices can end in `[Skill]`. All of it is off unless the RPG Sheet is on, shows skills, and dice or Decisions can roll them.
5. **Defeat State (`modules.defeat`)**:
   - Holds a loss across replies: *decided* (the consequence must reach the page) → *aftermath* (the story lives with it) → released once earned, at the reply limit, or by the player. A final outcome such as death holds the story as *ended*.
   - Starts on party down (once per time), a lost or surrendered board fight, or a defeat shown in a reply (Decision model, or the Clerk when Decisions is off). A defeat caused by a reply hangs on that swipe; one from a finished board fight survives swipes.
   - Allowed outcomes are drafted per chat from the card, the setting and the loss at hand, and edited in the HUD's Defeat tab. When the draft fails, a built-in list stands in until the next defeat. Unless the player edited the list, the scene itself is always one of the choices, and it decides when no answer comes in time. Dice and combat tools must name the cost of losing first (`defeat.requireStakes`).
