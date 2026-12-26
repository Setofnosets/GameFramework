# Planning Roadmap — Story Plans That Nudge, Never Railroad

Status: draft spec, 2026-12-25. Decided: plans may make the first move (section 5). All numbers are starting guesses, collected in section 11.

Build order: **(1) planner only → (2) one active plan → (3) first moves → (4) waiting plans, Library casting.**

Progress: step 1 built. First verdict: 9 of 11 rated plans were worth playing, but they were too tame. The planner is now bolder, names new characters and has settings (section 11); drafts made with those still need rating. Step 2 built (`src/modules/plan-run.js`) and played live on 2026-12-25 with a real narrator, Clerk and Decisions model, in a temporary chat: hints, a swipe, a wrong lead, a turned-away hint and openings, with and without the Decisions model. What that changed is marked *(live)* below. Step 3 built and tried on 2026-12-25 with the real narrator, Clerk and Decisions model, in a scripted scene outside SillyTavern: first moves at a break and in busy moments, taken up, refused and ignored, with and without the Decisions model. Step 4 built and tried on 2026-12-25 with the real models outside SillyTavern: drafting with Library characters, fitting them, adjusting a plan that waited, and a short scene in which a Library character turned up in a hint and the plan opened. Still to judge: longer play in real chats. Drafting is automatic now, and **Draft plans** in the Plans tab still works.

Builds on: the Defeat State pattern (`src/modules/defeat.js`, `src/host/defeat-director.js`), Author's Notebook, World State threads and seeds, NPC Bank, the Decisions passes before and after each reply.

---

## 1. Rules

1. A plan decides what the world brings to the player. It never decides what the player does, feels, or how things turn out.
2. The narrator never writes, lists or chooses plans. A background worker (the **planner**) does. The narrator gets at most one small step at a time.
3. A step is optional. The narrator may skip it, and a skipped or missed hint is never repeated louder.
4. Dice, combat results and Defeat State always win. Nothing from a plan is sent while a fight or a fresh defeat is being resolved.
5. What is on the page is canon. What is only in a plan is not.

## 2. What a plan holds

| Field | Example | Can it change? |
|---|---|---|
| Want | Tomas wants out of the city, and sells the crew's plans to pay for it | Never |
| Purpose | The player learns their fixer Tomas is selling them out, and must decide what to do about him | Never. A new purpose is a new plan |
| Source | `M41`: Tomas knew about the raid too early | Never |
| Fact | Tomas sells their plans to a buyer | Never |
| Cast | Tomas; someone new, "Corvin Hale, a polite buyer who pays too well" | Until that character appears |
| Hints | Tomas avoids saying where he was last night. Each also has its open question ("where Tomas was last night") and who must be there for it | Until shown |
| Routes (at least two) | The player looks into the money, or meets the buyer | Yes |
| First move | The buyer turns up and asks for Tomas | Until used |
| Kind | threat, opportunity, relationship, love, mystery, comfort, consequence, outside force or hidden group | Never |
| Mood and size | Quiet and sad; medium | Mood only |

A fact is either **borrowed** (it already exists as a Notebook truth, NPC secret or agenda) or **invented** by the planner. An invented fact becomes canon only when the plan opens. If the plan is dropped earlier, the fact is forgotten, the hints stay true, and a later plan may explain them differently.

## 3. Life of a plan

| State | Meaning | Moves on when |
|---|---|---|
| Waiting | Drafted, nothing on the page | It gets the active slot, or no longer fits (section 9) |
| Hinting | Active, placing its hints | Its hints are shown: 1 for small, 2 for medium (a third is optional) |
| Ready | Hints shown, waiting for an opening | The player takes a route, or the story makes a first move |
| Offered | The story made its first move; the player has not taken it up | The player takes it up (open), turns it away (closed as refused), or ignores it for 6 replies (expired) |
| Open | The situation is on the page | The player has dealt with it, or the reply limit passes |
| Closed | Done, refused, broken, expired or dropped by the player | — |

The player can open a plan any time after its first hint. Hint counts only hold back the story's own first move.

After a plan closes, the story rests for a few replies before another becomes active.

## 4. What the narrator sees

**Step** (hinting, when one is due):

> If this scene allows it, let this pass by: Tomas avoids saying where he was last night. One small detail that the player could see or hear right where they are, with no emphasis and no explanation. Nobody brings it to them as news. If it belongs to another place or does not fit, leave it out. Do not offer it as a choice.

**Guard** (from the first shown hint until the plan opens, only while its cast is present or mentioned):

> Still unexplained: where Tomas was last night. Do not bring it up or point to it: that is for the player to do. If they ask, do not answer or explain it, and do not wave it away as nothing: whoever is pressed about it dodges, lies or does not know.

*(live)* Without "do not bring it up", characters kept glancing at the clue in every reply. And a hint about another place was told to the player as news, which gives it far too much weight, so both the note and the planner now ask for things that can be seen or heard where the player is.

The guard also stays for the first 5 replies after a hint, when the player may ask about it without naming anyone, and for as long as the plan has someone new, whom nobody can recognise yet.

The guard is needed because the narrator doesn't know the fact. Without it, the narrator would invent an innocent answer as soon as the player asks.

**First move** (ready, at a natural break):

> Let this happen in this reply: the buyer knocks and asks for Tomas by name. Fit it to where the player is right now. It comes to them and waits for an answer: they can take it up, refuse it or walk away. It takes nothing from them, does not hurt or trap them, and settles nothing. Do not say what is behind it. Stop there, before the player reacts.

**Offered** (until the player answers): what came, that it is theirs to take up, refuse or ignore, and that it leaves quietly if they pay it no attention. The guard stays, without "do not bring it up". The narrator still does not know the fact.

**Someone from the Library** gets one line whenever a step or the guard names them, and while the plan is open: role, looks, manner and voice, as anyone meeting them could tell. *(live)* Left to itself, the narrator shows them without a name first, which is fine: the player does not know it yet.

**Turned away** (3 replies after a refused first move): it is over, nobody comes back about it, and no letter or message follows. *(live)* Without this the plan ended, but the narrator pushed a note about it under the door the next morning.

**Opening** (open): the fact, the situation, and one line saying that how it turns out is up to the player. This is the first time the narrator learns the fact.

Placement: outside the token budget, so the budgeter can't drop a step on some replies and not others. It goes before the NPC block, not at the very end like the defeat lock, because the last lines carry the most weight and a hint should stay light.

A step takes the mood of the current scene. The opening uses the plan's mood, drawn from Story Config and set against the last few scenes.

## 5. First moves

The story may open a plan itself. **All** of these must hold:

- The plan is Ready, so the player has already seen at least one hint.
- The player has had some replies to open it themselves and hasn't. They have not turned one of its hints away either.
- It is a natural break: the player's message ends with them waiting, resting, travelling, arriving or idle, **and** it does not leave them in danger, hiding, busy, facing someone who waits for an answer, or in an intimate moment.
- Nothing is in the way: no fight, no fight result still being told, no defeat, no intimate contest.
- There has been no other first move recently, in this plan or another.

The checks judge the break, not a comparison of location and time: the Clerk words the same place differently from reply to reply. *(live)* It takes two questions. With one, waiting behind the crates while guards search the pier counted as a break.

A first move goes before an extra hint when both are due.

**What it may do:** put something in front of the player, such as a visitor, a message, news, an object or an event nearby.

**What it may not do:** take something from the player, hurt them, trap them, or settle the matter. The player must be able to refuse, ignore it or walk away.

| Allowed | Not allowed |
|---|---|
| The buyer knocks and asks for Tomas by name | The buyer's men have already emptied the safehouse |
| A letter arrives in handwriting the player knows | The letter makes the player remember betraying someone |

**If the narrator skips it:** try again at the next natural break. After two skipped tries, the story stops trying and only the player can open the plan. If nobody could tell whether it happened, there is no second try, since that could bring the same visitor twice.

**If the player turns it away:** the plan closes as refused. It never gets a second first move, and the narrator is told to let it rest (section 4). What happened stays true and can feed a later plan after the rest.

**If the player ignores it:** it leaves by itself, and the plan expires after 6 replies.

## 6. Checks

Small questions added to passes that already exist, all yes/no except the second. Only the ones the current state needs are asked.

| When | Question | Asked |
|---|---|---|
| Before the reply | Does the player's message take one of the routes? | From the first shown hint until open |
| Before the reply | How does it treat the last hint: follows it up, no reaction, or turns it away? | Once, right after a hint is shown |
| Before the reply | How does it treat the first move, in the same three ways? | Every reply while offered |
| Before the reply | Does it end with the player waiting, resting, travelling, arriving or idle? | Only when a first move is due |
| Before the reply | Does it leave them in the middle of something? | Only when a first move is due |
| After the reply | Is the step, or the first move, on the page? | Only when one was sent |
| After the reply | Is the purpose now impossible, or the open question already answered? | While hinting or ready |
| After the reply | Has the player dealt with the situation? | While open |

- Judging the player's message *before* the reply means the narrator already has the fact when the player confronts Tomas.
- *(live)* A route counts only when the player asks about the exact open question or does one of the listed things. With looser wording, a different lead about the same crime opened the plan.
- *(live)* Yes means 0.6 or more, except for "is the hint on the page?" (0.4): hints in passing score as low as 0.5, missing ones 0.16 at most. For "in the middle of something" it is 0.5: natural breaks scored 0.55 at most and mostly under 0.25, busy moments 0.64 or more.
- *(live)* The first move must itself take place. With "or at least beginning", boots on the stairs counted as the visitor.
- *(live)* A dodge or a lie is not an answer. The Clerk took one for the answer and ended the plan just as the player asked, so a direct question now always wins over "already answered".
- *(live)* A hint that needs someone waits until they are in the scene. While World State has nobody on record yet, the narrator judges that: the Clerk may skip the scene in quiet replies, and then every such hint stayed out.
- *(live)* The Clerk can take a minute. When the player has already gone on, the next plan starts on the newest reply instead of waiting for a quiet moment.
- The pass before a reply is skipped when it has no questions, so with few other Decisions tasks on, a plan can add that call.
- **Without the Decisions model**, the Clerk answers in its normal pass. Openings are then noticed one reply late, and the guard covers the gap. It judges the break on the player's last message and the reply to it, so the first move comes one message later. Nothing judges that new message, except that speech in it (quotation marks or a dialogue dash) holds the move back. *(live)* Telling the narrator to skip the move when the player is busy does not work: it made the move in 7 of 8 replies across two busy scenes. So a player who goes from resting straight into something without speaking can still be interrupted.
- The Clerk gets the steps and routes but never the purpose or the invented fact, because it could record them as if they had happened.
- The check after a reply normally reads only its first 3,000 characters. When a step was sent it reads up to 12,000, so a hint in the middle of a long reply is not missed and sent again.
- Code can catch some breaks without a question, such as a cast member deleted from the NPC Bank or a cited record that is gone. NPC records have no "dead" marker, so a death needs the question.

## 7. Changing and dropping

- **Missed hint** (shown, no reaction): costs nothing. Rest, then try a different hint.
- **Turned away:** twice while hinting or ready drops the plan.
- **Broken:** purpose impossible, or the narrator settled the open question another way. Drop it, never patch it.
- **Expired:** the hint window or the opening window ran out.
- The planner rewrites the hints nobody has seen yet, the routes, the first move and the mood when no hint suited the scene for 5 replies, when no hint is left, or after 15 replies. At most 3 times per plan, and it may answer that the plan no longer fits, which ends it.
- The planner may only rewrite fields marked changeable in section 2. Code discards any other change it returns.
- *(live)* A rewritten hint must still be a trace of what the plan's people are doing. Without that rule the new hints were odd details that had nothing to do with the plan.

## 8. Making plans

**When:** the active slot is free, the rest is over, and there are at least two loose ends to work with. Also when a hint needs replacing. Never during a fight or defeat.

**Input:** a numbered list of loose ends built by code: threads, seeds, NPC agendas, secrets and hooks, unseen off-screen events, Notebook truths, faction goals, hints left by dropped plans, and recent player choices with their message number. Seeds are already collected by the Clerk but don't reach the narrator while the Notebook is on, so they are free material.

**Kinds:** code draws five kinds the planner may choose from, weighted by the player's settings and without the last picked kind. Left to itself, the planner settled on mystery and relationship.

**Boldness:** a loose end is the seed of a plan, not its limit. The planner may invent motives, feelings, people and groups behind it, as long as nothing that happened contradicts them.

**Output:** three candidates of different kinds. Code rejects a candidate that:

- cites a number that isn't on the list, or quotes words that aren't in that source,
- repeats the kind of the last plan,
- has fewer than two routes,
- is of a kind the player turned off,
- needs more new people than the settings allow, or
- fails a yes/no check: it states what the player does or feels (0.7 or more), it already tells how the matter ends, its first move takes, hurts, traps or settles, or a hint gives the secret away (0.6 or more each). A plan that could not be checked is rejected too.

*(live)* The check no longer sees the routes. They always say what the player could do, and a good plan was rejected for it. The way it ends is a question of its own now, because the combined one missed it.

*(live)* Someone the story shows but never names (the stablehand, her husband) is not a new person, even when the plan gives them a name. The planner copies the words the story uses for them, and code looks those words up in the messages, the records and the character card. Good plans were rejected for this in chats with few tracked characters. The narrator is told who the made-up name belongs to, so it does not bring in a second person.

*(live)* A draft takes one to three minutes. A thinking model can use up 16,000 tokens, so the limit is now 32,000, then 16,000, then the usual one if the model refuses.

**Pick:** ask which one fits the story best, then draw by weight, like `drawOutcome` in Defeat State.

**Cast order:** a known NPC, then someone mentioned but never met, then someone new. A new person or group has a name in the plan, but no NPC record until they are on the page.

**No good candidate** means no plan. Try again after the next rest. After a failed call, wait 5 replies.

**When it starts:** a draft made after one reply starts after the next one. The player's ratings count: "Would not play" is never used, "Would play" goes before the pick. **Use this plan** starts one at once, or as soon as its Library character is ready.

### Casting from the Library

- **Who the planner sees:** up to 12 characters with a number, name, age, role and a line about their nature. Left out are empty entries, the player character, the chat's main card, and anyone already in the story, in any of their forms. Characters named in the player's wishes come first, chance picks the rest.
- **Rules:** they count as new people, so they need "New characters: Allowed, with a name". They keep their name. Nobody under 18 can be in a love plan.
- *(live)* The planner sometimes gives the number of somebody else. The name decides then, because the rest of the plan uses it.
- **Fit into story** runs when the plan is about to start, not when it is drafted, since most waiting plans may never start. It is told their hidden part, which may only go into their agenda, secrets and story hook. In five live tries, nothing else gave it away. *(live)* One of five answers was longer than the usual 4,000 tokens, so the limit is 16,000.
- **If that fails**, or the character has left the Library, the plan goes on with just the name and the part, like any other new person.
- **NPC record:** made once the story has named them, on that reply, so a swipe takes it back. It leaves out agenda, secrets, goals and hook until the plan opens. If the Clerk made a record first, this one fills it in.

## 9. Several plans

One active, up to three waiting. The narrator never sees the waiting ones, and code chooses between them, not a model.

**In line:** every plan of a draft that was not rejected, not only the pick. Favourites first, then the newest drafts. Left out are plans the player ruled out, kinds left out in this chat, plans that already ran, plans older than 120 messages, and plans whose source is gone: a resolved thread, a truth that came out, a deleted person or message. Other sources drop off capped lists by themselves, so they are not checked. A new draft is only made when nobody is in line.

**Next plan**, by the first rule that tells two apart:

1. The player marked it "Would play".
2. It explains a detail that is already on the page.
3. It is the pick of a draft made in the last 20 messages.
4. Its people are in the scene, or else were just mentioned. A plan with only new people counts as mentioned.
5. It is not of the kind that just ended.
6. It was the pick of its draft, however old.

**Late start:** after more than 20 messages in line, the planner first writes new hints, routes and first move for where the story is now. If it says the plan no longer fits, the plan is gone and the next reply tries the one after it.

**Swapping:** when no hint of the active plan has been shown and none suited the scene for 5 replies, a waiting plan whose people are in the scene takes over, and the first one goes back in line. A plan that gave up its place this way cannot take one back the same way, so two plans never keep trading places. After the first shown hint, or when the player chose the plan, it keeps its place until it closes.

## 10. Facts, storage and spoilers

**Holding facts back.** A borrowed fact already reaches the narrator, so the plan must hold it back until it opens, closes or is paused. The places are:

- Notebook truths (`projectForPrompt` in `src/modules/notebook.js` sends every unrevealed one)
- `Secrets` and `Agenda` in the NPC dossier, and the agenda in the shorter version (`src/modules/npcs.js`)
- the one-line roster entry, which falls back to the agenda (`stubLine` in `src/core/entities/npc-casting.js`)
- `Agenda` for people in the scene, and `Secret` while the Notebook is off (`src/modules/world.js`)

Only the exact item the plan cites is held back.

An invented fact is added to the Notebook as a hidden truth when the plan opens, so it outlasts the plan. With the Notebook off, only the opening itself carries it.

**Storage.** New module `planning` (`src/modules/planning.js`, `src/host/plan-director.js`), event-sourced:

- Results of a reply hang on that reply, so swiping it undoes a hint.
- Results of the player's message, and drafts, hang on the player's message. The planner reads only up to there, so swiping a reply doesn't waste a draft.
- Drafts only fill the waiting list. Starting a plan is its own entry on a reply, because entries replay in message order.
- Each kind of entry needs its own `source` name. Two entries with the same source on one reply replace each other.
- Random draws happen before recording, never in `apply`.
- The planner runs in the background and never holds up a reply.

**Spoilers.**

- No toasts. Plan entries stay out of the reply pill, like Defeat's reply counts.
- Plan text is blurred in the X-Ray preview and the prompt log until clicked.
- SillyTavern's own prompt viewer and the model's visible reasoning can't be hidden. They show at most the current step, guard or opening, never a waiting plan.
- The HUD shows a status without spoilers: "1 plan is running. 1 of 2 hints shown. 2 more waiting."
- Controls that work without reading the plan: **Drop it**, **Not this kind**, **Pause**. A separate **Show plan** reveals it.

## 11. Settings

Module off by default in every preset. Own connection profile, like the casting director.

Set by the player in the Plans tab, saved with the Trackers & World settings:

| Setting | Choices |
|---|---|
| How bold | Low-key, **mixed** (at least one bold plan of three), bold |
| New characters | **Named**, unnamed, none. Up to two per plan, or one when low-key |
| Characters from your Library | Never, **when one fits**, rather than inventing someone |
| Each kind | Often, **normal**, never |
| What you would like to see | Free text, sent to the planner as a direction |

Still fixed numbers:

| Setting | Small | Medium |
|---|---|---|
| Hints before the plan is Ready | 1 | 2 (up to 3) |
| Replies to place them | 10 | 30 |
| Replies to open once Ready | 20 | 20 |

| Setting | Value |
|---|---|
| Quiet replies after a shown hint | 3 |
| Quiet replies after a missed hint | 5 |
| Tries before replacing a step the narrator skips | 3 |
| Replies the player gets before a first move | 6 |
| Replies between first moves | 20 |
| Longest an open plan lasts | 6 replies |
| Replies an ignored first move waits | 6 |
| Tries for a first move the narrator skips | 2, with 3 quiet replies between |
| Replies that keep a refused first move away | 3 |
| Rest after a plan closes | 5 replies |
| Plans in line | 3 |
| Messages before a waiting plan is adjusted, and given up | 20, and 120 |
| Library characters shown to the planner | 12 |
| Quiet replies when nobody could tell if a hint was shown | 3 |
| Quiet replies once the plan is Ready, before an extra hint | 6 |

## 12. Build steps

1. **Planner only.** Loose-end list, drafts, rejection rules, the pick, and a hidden viewer. Nothing reaches the narrator. *Done when* you have read about 20 drafts from three long chats and would want to play at least half. If not, fix the planner before going on.
2. **One active plan.** Small and medium, with known and new characters, since the bolder plans depend on new ones. Steps, guard, player openings, checks, holding facts back, spoiler masking, blind controls. *Done when* a full plan plays through, a swipe undoes a hint, and ignoring everything ends the plan quietly.
3. **First moves.** Section 5. *Done when* none lands in the middle of something, and turning one away really ends it.
4. **The rest.** Waiting plans, casting from the Character Library with Fit into story. *Done when* a second plan starts without a new draft, a plan that waited too long is adjusted or dropped, and a Library character enters the story without their file giving the plan away.

## Left out for now

- Long plans (four or more hints).
- Two plans running at once.
- Plans written or edited by the player.
- Adopting the player's own theory when it explains the hints better than the plan does. Worth trying after step 4.
