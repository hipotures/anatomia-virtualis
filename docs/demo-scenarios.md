# Anatomia Virtualis • The Red Thread / Czerwona nić

**Scenario schema 1 · Desktop, touch browsers and immersive VR**

> Start at the place where you can feel your pulse. Follow the vessels from the wrist into the chest. Open the thorax, find the arch, then put the body back together. The final view reveals the theatre inscription beside the figure. This time the viewer knows where to look.

## Release stages

1. **Watch** loads [red-thread.json](../web/assets/scenarios/red-thread.json) from the local server. The JSON is authoritative for ordering, labels, narration, camera parameters, actions and timing. The storyboard below records editorial intent and visual acceptance targets. Use the independent Debug benchmark to measure performance.
2. **Capture service** is planned. The browser currently retains clean and captioned PNG blobs for the most recent run in memory. Starting another run or closing the page discards them. No upload takes place. Section 5 defines the future server API.
3. **Practice** is planned. The pack reserves the lesson order and checkpoint IDs. Section 3 describes the teaching flow.

### Start and stop

- Desktop uses **Demo** in the control deck. Use **Space** to pause or resume and **Esc** to stop.
- On a phone open **Controls → More → Demo**. Both flat views use the corner icons for pause, resume and stop. The controls have localized accessible names and stay outside the PNGs. They use the perspective orbit camera and adapt to the viewport. Neither enters XR.
- In an active VR session open **Demo** on the information panel. Use **A** to pause or resume and **B** to stop. Physical tracking remains live during scripted movement. MR is excluded.
- Choose the presentation mode and optionally **Test voice**, then select **90 s** or **4 min**. Playback includes automatic motion. Wait for initial atlas loading, finish manipulations, exit drill-down, close split views and finish quizzes or benchmarks first. The player requests the highest available geometry and high shading before starting its clock. This can be demanding on headsets and phones.
- After playback the menu offers a WebVTT download for completed cues. The browser keeps the run at `window.__AV__.watch.player.run`. For developer inspection await `Promise.all(player.host.pending)` and read `player.host.frames.get(sceneId)`. Each pair contains `clean` and `captioned` blobs. Check `shot.captureError` for failures.

## 1. Two cuts of one film

Scene IDs are stable across editions. The times below are nominal start times in text-only mode. Preparation, frame boundaries, pauses, extra settling and longer speech can extend wall time. Every scene has its own clock.

| ID | Quick · start | Full · start | Visual payoff |
|---|---|---|---|
| `hall` | 00:00 | 00:00 | Theatrum, a whole figure and an invitation |
| `wrist` | 00:10 | 00:14 | Two parallel vessels and one landmark |
| `arm` | — | 00:28 | A second line appears beside the artery |
| `shoulder` | — | 00:42 | Lift the clavicle and follow the vessel beneath |
| `route` | 00:18 | 00:56 | A single route from wrist to chest |
| `table` | — | 01:10 | Match the clavicle to the body on the Lab table |
| `peel` | 00:26 | 01:24 | A window opens over the ribs |
| `split` | 00:34 | 01:38 | The cut surfaces separate |
| `question` | — | 01:52 | A real pin, a silent question |
| `reveal` | 00:42 | 02:06 | The arch and its three branches |
| `neck` | — | 02:20 | A paired ascent toward the jaw |
| `skull` | — | 02:34 | The face becomes transparent |
| `eyes` | — | 02:48 | The eyes and optic nerves seen from above |
| `gallery` | 00:50 | 03:02 | Seven systems open, pass through the foreground and return to a single row |
| `radial` | 01:09.5 | 03:26 | One body opens in three dimensions |
| `return` | 01:20 | 03:45 | The figure stands beside the theatre inscription |

### PresentationMode and narration

Choose English or Polish in Demo, View or Settings. In VR use Demo or the Menu + voice selector on the navigation panel. All selectors share one browser preference for the interface, captions, voice preview and narration. The LA/PL/EN row changes anatomical names only. Freeze the interface language and `presentationMode` at Start. Include both fields in the future `run.json` and comparison key.

| Mode | On screen | Sound |
|---|---|---|
| `text-only` | Title and one or two sentences from `caption` | None |
| `text-voice` | Title and optional single-line `compactCaption` | Narration |
| `voice-only` | No caption surface. Scene pins remain visible. | Narration |

Each of `en` and `pl` supplies its own two-to-four-word `title`, `caption` and spoken `narration`. Optional `speechOverride` replaces only synthesized speech, for example to adjust Latin pronunciation. Never display it or export it to subtitles. Optional `audioClip` is a relative MP3 or Ogg path beneath `/assets/scenarios/`. Remote URLs, parent paths and redirects are disallowed.

A `NarrationProvider` exposes synchronous `unlockFromUserGesture()`, `speak(cue, { signal }) -> Promise<{durationMs, status}>` and `stop()`. The start gesture unlocks playback before any asynchronous loading. Text uses `NullNarrationProvider`. Voice tries `PrebakedAudioProvider`, then `BrowserSpeechProvider` when a clip is absent or unusable. This pack includes no recordings. Speech depends on device language support and browser policy. Local voices are preferred, but the platform may use an online service. Use Test voice to hear the opening cue. `TimedStubNarrationProvider` provides silent simulated speech for tests.

### Per-scene clock

| Phase | Quick | Full | Exit condition |
|---|---|---|---|
| `transition` | 2.5 s | 5 s | Finish eased framing and actions. |
| `settle` | ≥ 0.5 s | ≥ 0.5 s | At least two consecutive rendered frames with the requested geometry ready, including split refinement. |
| `present` | ≥ 4 s | ≥ 7.5 s | Fade in over 450 ms and start speech together. Require both the minimum hold and a terminal narration result. |
| `capture` | Next frame | Next frame | Copy the fully presented image once before fade-out. PNG encoding continues asynchronously with `toBlob`. |
| `outro` | 1 s | 1 s | Fade the caption and optionally dip for a change of view. |

Each edition defines default `phases`. Scene phases override the defaults, then the edition’s `phaseOverrides` apply by scene ID. The table shows defaults. The gallery holds for 15.5 s in Quick and 19 s in Full. Radial holds for 5.5 s and 12 s respectively. Both animate during presentation and settle before capture. The unpaused presentation clock drives motion even when narration restarts. The 25 s watchdog aborts unresponsive speech and records `timeout`. Missing voices return `unavailable` and the minimum hold still applies. Preparation and settling fail after 60 and 30 seconds respectively. Pausing interrupts the current utterance. Resume restarts unfinished speech. A fresh abort token prevents late callbacks from affecting later cues. Scene changes, cancellation and session loss stop audio. Hiding a flat browser tab pauses playback.

The interval in `captions.<lang>.vtt` begins at actual presentation and ends at capture, excluding paused time. Spoken modes export the narration, including in voice-only runs. Text mode exports title and caption. Use these measured intervals for editing.

### Transitions that preserve orientation

- **Move** when poses are compatible. Carry one landmark through the move. Interpolate the look point, distance and shortest-angle rotation. Keep the horizon level. Avoid constant spinning while text is visible.
- **Reveal** when visibility changes. Progress along the structure, move a plane, peel in steps or ease the actual transform. When only a binary material or visibility switch is available, mask the switch with a brief soft dissolve.
- **Dip** for a room, scale or posture change. Fade the old view over the last 0.6 s, swap the scene only under full cover, then bring up the new view over the first 0.8 s. Keep the landmark in the same part of the frame. Use a dark blue-black field, never a white flash. On a slow device wait under cover. No unmasked camera reset, teleport, snap turn or standing-to-supine flip.
- **Quick shortcuts.** Wrist → route pulls back along the forearm. Route → peel starts already beside the table under a dip. Split → reveal rejoins the cut under cover and opens directly on the vessels. Reveal → gallery matches the vascular silhouette to its place in the row. Omitted scenes must leave no state dependencies.

## 2. Shot cards and final captions

The **PL** and **EN** lines are storyboard copy. Use the pack for runtime wording. The bold phrase is the short heading and the following sentence is the body. The captions describe what is actually visible at the hold. Do not speak or display the production notes. Use the interface language from Settings, independently of Latin/Polish/English anatomical nomenclature.

### 01 · hall — The invitation

**PL**  **Czerwona nić** — Gdzie wyczuwasz tętno? Spójrz na lewy nadgarstek modelu.

**EN**  **The red thread** — Where do you usually feel your pulse? Look at the model’s left wrist.

Open in Theatrum. Standing model, 1.75 m preset, realistic palette, fascia hidden. Begin slightly off axis. Settle into a frontal full-length portrait with a small warm accent at the model's left wrist. Return to this body pose from a slightly different angle at the end.

**Desktop** Ease from a 12° three-quarter offset to the front. Keep feet, head and both hands in frame. **VR** Let the room emerge around a stationary viewer. Frame the whole figure ahead with a level horizon. **Check** The model's left wrist is on the viewer's right in the frontal view.

### 02 · wrist — Two lines

**PL**  **Od strony kciuka** — Przy nadgarstku wyróżniona tętnica promieniowa biegnie obok kości promieniowej.

**EN**  **On the thumb side** — At the wrist, the highlighted radial artery runs beside the radius.

Dip to Studio, matching the wrist accent. Keep the left hand and thumb as orientation cues. Reveal the radius, ulna and both forearm arteries through softened surrounding tissues. Trace the radial artery from its distal end toward the elbow with a narrow amber outline. The trace is an inspection guide, with no animated blood flow.

**Desktop** Frame the distal forearm and base of the thumb diagonally. **VR** Bring an enlarged forearm study into a comfortable inspection space, with the original wrist position indicated briefly in context. Show the actual magnification. **Check** Both arteries are distinguishable and the thumb remains identifiable.

### 03 · arm — A neighbouring structure

**PL**  **Dwie różne drogi** — Porównaj przebieg nerwu pośrodkowego i tętnicy ramiennej w ramieniu.

**EN**  **Two different paths** — Compare the median nerve with the brachial artery in the upper arm.

Move up the model's left arm. Keep the humerus subdued. Reveal the median nerve in a contrasting system colour beside the brachial artery. Briefly emphasize each in turn, then leave both visible. Use a solid highlight and a fine outline to distinguish them even without colour.

**Desktop** Track from the elbow to mid-arm with a shallow medial arc. **VR** Move the study window upward and allow a small side lean for parallax. **Check** Neither line disappears into the bone.

### 04 · shoulder — Lift the roof

**PL**  **Pod obojczykiem** — Odsunięcie lewego obojczyka odsłania tętnicę podobojczykową.

**EN**  **Under the clavicle** — Moving the left clavicle aside reveals the subclavian artery.

Follow the axillary artery toward the shoulder. Fade the superficial muscle layer. Lift the left clavicle slightly forward and upward with its original outline or a short guide line still visible. Keep the scapula and proximal humerus as anchors. Hold the displaced bone. Return it before the next wide shot.

**Desktop** Use a front-oblique shoulder close-up. **VR** Keep the bone clear of the viewer and move it sideways into open space. **Check** The displaced bone, its original position and exposed vessel all fit.

### 05 · route — The entire thread

**PL**  **Od nadgarstka do klatki piersiowej** — Podążaj za wyróżnionymi tętnicami lewej kończyny górnej.

**EN**  **From wrist to chest** — Follow the highlighted arteries of the left upper limb into the chest.

Pull back until the left wrist, shoulder and upper thorax fit together. Progressively emphasize radial → brachial → axillary → left subclavian artery. Leave the chain visible against a faint skeleton. Highlight the actual meshes. Never fill gaps in the source with invented vessels.

**Desktop** Place the shoulder high in the frame and the wrist low on the opposite diagonal. **VR** Keep the chain in the central field of view with little imposed yaw. **Check** No right-side branch has been substituted.

### 06 · table — Change the point of view

**PL**  **Przy stole sekcyjnym** — Na modelu leżącym na plecach odszukaj oba obojczyki i mostek.

**EN**  **At the dissection table** — Find both clavicles and the sternum on the supine model.

Dip to the actual Lab table and supine pose. Let a brief translucent view of the upper chest reveal the clavicles and sternum. Hold with the table edge and head visible for orientation. Match the left clavicle from the previous shot.

**Desktop** Glide from a wide view along the table to an oblique overhead view. **VR** Establish the viewer beside the table under cover. Use a short lateral inspection path and let the viewer look down naturally. **Check** The back rests on the table and the head clears its edge.

### 07 · peel — A window in the chest wall

**PL**  **Warstwa po warstwie** — Dwa ruchy pędzla odsłaniają żebra po lewej stronie klatki piersiowej.

**EN**  **Layer by layer** — Two brush strokes expose the ribs on the left side of the chest.

Start with the intact chest on the Lab table in both editions. Move closer. Run two deliberate layer-locked Brush Peel strokes over the model's left pectoral region using actual surface hits. Leave the other side intact for comparison. Briefly show the brush contact point, then remove it. Verify the ribs are exposed. If the hits are insufficient, complete the window using the named left pectoral parts and log that fallback.

**Desktop** Look nearly down the surface normal with the sternum near the centre line. **VR** Lean nearer and slightly across the table without intersecting the model. **Check** The held frame visibly contrasts exposed ribs with intact muscle. The next scene starts from an unpeeled specimen.

### 08 · split — A new plane

**PL**  **Przekrój klatki piersiowej** — Rozsunięte części modelu pokazują, co znajduje się za mostkiem.

**EN**  **Through the chest** — The separated sections reveal what lies behind the sternum.

Dip to an upright Studio thorax. Pass an oblique plane through the upper chest near the sternum. Let the two halves glide apart along the plane normal. Start around 0.22 m total separation. Adjust the view so an exposed surface and the sternum remain legible. Remove the helper plane before capture. Wait for deferred split refinement.

**Desktop** Arc gently toward the exposed surface. **VR** Separate the halves mostly sideways and inspect from a small lateral offset. **Check** Both halves and a clear gap are visible. Do not imply a diagnostic scan or a filled physical tissue section.

### 09 · question — A quiet pin

**PL**  **Rozpoznaj strukturę** — Jak nazywa się zaznaczony łukowaty odcinek naczynia?

**EN**  **Name the structure** — What is the curved section of the vessel marked by the pin?

Rejoin under cover. Isolate the great-vessel group in Studio. Keep the ascending and descending segments and the three superior branches. Place the atlas pin on the visible surface of the arch. Suppress answer labels, search results and metadata overlays. In Watch wait silently until the next cue. In Practice use the interaction specified below.

**Desktop** Frame the arch in a left-anterior oblique view. **VR** Enlarge the group uniformly around its centre, keeping the pin at the same depth as its target. **Check** The pin tip touches visible geometry and the answer is absent from the picture.

### 10 · reveal — Three branches

**PL**  **Łuk aorty** — Widzisz trzy gałęzie łuku. Do której prowadził ślad od nadgarstka?

**EN**  **The aortic arch** — Three branches are visible. Which one did we trace from the wrist?

Use the question's exact viewpoint even when entered directly from Split. Remove the pin and warm the arch. Highlight the brachiocephalic trunk, left common carotid artery and left subclavian artery in sequence. Hold with the last branch outlined in the original wrist accent. A tiny bilingual answer tag may read **Lewa tętnica podobojczykowa / Left subclavian artery**, in the selected language only. Hide it if it would cover a branch.

**Desktop** Let the highlights carry the shot. **VR** Keep the study stationary for recognition. **Check** All three branch origins and the curved arch fit. Never generate a pulse or infer cardiac motion.

### 11 · neck — A paired ascent

**PL**  **Po obu stronach szyi** — Porównaj lewą i prawą tętnicę szyjną wspólną na tle żuchwy.

**EN**  **Two sides of the neck** — Compare the left and right common carotid arteries against the outline of the jaw.

Move up from the arch and widen to show the two common carotids, with the mandible above and the clavicles below. Keep origins distinct. Trace both sides at equal speed and let the highlights settle.

**Desktop** Finish in a symmetric front view. **VR** Raise the point of interest without rolling the room. **Check** Both vessels are visible and the right common carotid is not presented as a direct fourth branch of the arch.

### 12 · skull — The face beneath the face

**PL**  **Pod mięśniami twarzy** — Przez półprzezroczyste tkanki widać brzegi oczodołów i żuchwę.

**EN**  **Beneath the face** — The translucent tissues reveal the orbital rims and the mandible.

Keep the jaw in place while the face appears. Transition to Ghost Skeleton. Make a short lateral inspection across the cheek and settle with both orbits visible. Let the near cheekbone pass in front of the far orbital rim during the move to establish depth.

**Desktop** Ease from three-quarter to near-frontal framing. **VR** Use the benchmark's side-lean idea around a stationary head with a smaller excursion. **Check** No bone is clipped by the near plane and neither orbit is covered by text.

### 13 · eyes — A second thread

**PL**  **Za oczami** — Prześledź oba nerwy wzrokowe od gałek ocznych do skrzyżowania wzrokowego.

**EN**  **Behind the eyes** — Trace both optic nerves from the eyeballs to the optic chiasm.

Match the two orbits to a paired study of the eyes. Dissolve the skull, keep both eye shells and optic nerves, and reveal both halves of the chiasm. Keep adjacent tract segments subdued. This is a new visual comparison. Clear all arterial accents before it starts.

**Desktop** Move toward a superior-oblique view with the eyes in the foreground. **VR** Tilt the enlarged study toward the viewer under a dip. Preserve the viewer's horizon. **Check** Two nerves can be followed to the centre without a floating label obscuring the junction.

### 14 · gallery — Seven readings of one body

**PL**  **Siedem układów** — Każdy układ zachowuje tę samą skalę. Porównaj zasięg naczyń i nerwów.

**EN**  **Seven systems** — Every system keeps the same scale. Compare the reach of vessels and nerves.

Dip to the full standing atlas in Studio. Switch to the system palette and ease System Spread from zero to the complete gallery. Use the actual system widths. Align the feet and fit the transformed union. Keep the vascular and nervous silhouettes easy to distinguish.

With `carousel: true`, start on the full row. Zoom toward the leftmost system, pass each specimen through the foreground at a continuous pace, then recover the wide composition for capture. The pass occupies 66% of the hold. On flat screens skip systems entirely outside the camera frustum. In VR move the systems toward a fixed viewer and keep tracking live. Check both outer figures at capture and the clearance below the controls during the pass.

### 15 · radial — Inside the assembly

**PL**  **Widok rozstrzelony** — Poszczególne struktury odsuwają się od siebie, odsłaniając głębsze warstwy.

**EN**  **Exploded view** — Individual structures move apart to reveal deeper layers.

Close the gallery continuously to zero. At zero switch to Radial and let individual structures separate to a starting factor of 0.50. Use the atlas palette. Frame the moving envelope, including its vertical lift. Keep a recognisable central skeleton. Hold before the return.

During presentation, turn the separated model around its vertical axis by `turnDeg` (60°). Ease to a stop before capture. Keep the viewer still while the anatomy turns. **Check** No part crosses the viewer, floor, caption or screen edge. Treat offsets as a display arrangement.

### 16 · return — Close the loop

**PL**  **Z powrotem w całości** — Spójrz jeszcze raz na nadgarstek. Potrafisz odtworzyć drogę do łuku aorty?

**EN**  **Whole again** — Look back at the wrist. Can you retrace the route to the aortic arch?

Reverse Radial smoothly. Recover Theatrum, the standing pose, lighting, palette and wrist accent under a dip. Use the closing view to offset the figure to the right and reveal the theatre inscription. Check the hands, feet and lettering in portrait and landscape.

**Desktop and VR** Reuse the opening reference transform. Preserve live tracking. **Check** With captions excluded, the first and last reference views should match. This is the visual ending and a built-in check for leaked state.

## 3. Planned Practice • Find the arch / Znajdź łuk

**Learning goal.** Given a left forearm, then a thorax in a different pose, the learner can identify the radial artery, expose the rib cage and recognise the aortic arch without a name label. Allow desktop clicks and actual VR ray or pinch input. Freeze the script while awaiting input, preserve live rendering and head tracking, and turn on only the tool needed for the task. Do not start the benchmark's input lock during a checkpoint.

Use the lesson order from the pack and the full edition's preparation moves. Replace the Watch caption with the task **before** the learner sees a solution. Let the student choose **Hint / Podpowiedź**, **Show me / Pokaż**, **Try again / Spróbuj ponownie** or **Continue / Dalej**. No forced answer deadlines. Keep a clean retry snapshot at entry to each checkpoint.

| Stop | Task and first hint | Success and recovery |
|---|---|---|
| `wrist` | **PL** Wskaż lewą tętnicę promieniową. *Spójrz od strony kciuka.* **EN** Select the left radial artery. *Look on the thumb side.* | Remove the automatic highlight. Accept only the left radial artery, picked on its visible surface. If the ulnar artery is chosen, keep both visible and indicate the thumb. On success trace the artery toward the elbow. |
| `peel` | **PL** Odsłoń żebra po lewej stronie modelu. *Zacznij obok mostka. Przeciągnij pędzel na zewnątrz.* **EN** Expose the ribs on the model’s left. *Start beside the sternum. Brush outward.* | Start intact. Retain the brush layer lock. Check an actual exposed left rib with a visible surface hit inside the chest region and preserve the opposite side. A stroke count alone cannot pass. Undo and retry locally. Show me replays the two recorded paths. |
| `question` | **PL** Wskaż łuk aorty. *Znajdź zakręt między częścią wstępującą a zstępującą.* **EN** Select the aortic arch. *Look for the bend between the ascending and descending portions.* | Remove the pin in Practice. Accept only the resolved arch. On an adjacent segment, briefly mark the selected segment, reset the highlight and invite another pick. Use `reveal` for feedback. |

**Transfer task.** After the first correct arch pick, change the viewing angle by about 20° under a smooth move and remove the highlight. Ask **PL** „A teraz z tej strony?” / **EN** “Can you find it from this side?” Require a fresh pick. This distinguishes remembering a screen position from recognising a structure. Ignore held triggers until release.

At completion report **found independently / with a hint / shown / skipped** per checkpoint, including the transfer attempt. Allow targeted replay. Keep the results local by default. Practice does not automatically upload student responses, names or screenshots. An instructor may explicitly export the same clean, authored reference frames as Watch.

## 4. Scenario data contract

The native ES modules `scenario.js`, `watch-player.js` and `narration.js` validate and resolve content, sequence frames and provide audio. `watch-scene.js` applies the scene through the atlas APIs. `watch-overlay.js` draws the card and captures the rendered buffer or a separate render using the live left-eye projection. `watch.js` owns the UI and session lifetime.

The pack contains a schema version, stable ID, revision, named structure targets and groups, named views, scenes and edition playlists. Views use body-local centers and extents in metres, with angles in degrees. Each scene selects a room, view, visibility groups and one supported action. An empty group list restores the assembled atlas. The validator resolves unique source names against the loaded manifest before enabling Start. It rejects missing selectors, unknown actions, incomplete language blocks and invalid timings. A transition from a different room or split is covered even if the shorter edition skips a connecting scene.

Example scene with the Full timing defaults expanded. The production pack inherits these values so Quick can reuse the same card.

```json
{
  "id": "question",
  "view": "great-vessels",
  "room": "studio",
  "groups": [
    "vessels"
  ],
  "action": "pin",
  "target": "arch",
  "dip": true,
  "en": {
    "title": "Name the structure",
    "caption": "What is the curved section of the vessel marked by the pin?",
    "compactCaption": "Identify the pin",
    "narration": "Look at the bend in the vessel. Can you name the segment marked by the pin?"
  },
  "pl": {
    "title": "Rozpoznaj strukturę",
    "caption": "Jak nazywa się zaznaczony łukowaty odcinek naczynia?",
    "compactCaption": "Zadanie ze szpilką",
    "narration": "Spójrz na zakręt naczynia. Czy potrafisz nazwać odcinek wskazany szpilką?"
  },
  "phases": {
    "transitionSec": 5,
    "settleSec": 0.5,
    "settleFrames": 2,
    "minHoldSec": 7.5,
    "watchdogSec": 25,
    "capture": true,
    "outroSec": 1
  }
}
```

Run `node scripts/verify_watch.mjs` for deterministic pack, clock, interruption and VTT checks. Run `node scripts/verify_watch_browser.mjs` against a rebuilt local server with the atlas mounted. Set `AV_TEST_URL`, `AV_CHROME` and `AV_PLAYWRIGHT` as for the XR benchmark verifier. Optional `AV_WATCH_REPORT` saves review images. Browser simulations cannot verify physical audio routing, stereo comfort, head tracking or frame pacing.

### Manifest bindings

The following are exact `za_name` strings in the inspected Z-Anatomy exports. Resolve them at launch. Never hard-code runtime numeric IDs or use translated display text for picking. Preserve the suffix and verify system, TA2 code and laterality when present. Both sides can share a TA2 code. Check each group for ambiguity and visible geometry in the mounted shard.

| Binding | Exact source names |
|---|---|
| Left forearm | `Radial artery.l`, `Ulnar artery.l`, `Radius.l`, `Ulna.l` |
| Arm | `Brachial artery.l`, `Median nerve.l`, `Humerus.l` |
| Shoulder | `Axillary artery.l`, `Left subclavian artery`, `Clavicle.l`, `Scapula.l` |
| Chest | `Body of sternum`, `Manubrium of sternum`, `Clavicle.r`, `Clavicular head of pectoralis major muscle.l`, `Sternocostal head of pectoralis major muscle.l`, `Pectoralis minor muscle.l` |
| Peel check, accept any exposed target | `Third rib.l`, `Fourth rib.l`, `Fifth rib.l`, `Sixth rib.l` |
| Great vessels | `Ascending aorta`, `Aortic arch`, `Thoracic aorta`, `Brachiocephalic trunk`, `Left common carotid artery`, `Left subclavian artery` |
| Neck and face | `Right common carotid artery`, `Mandible`, `Frontal bone`, `Zygomatic bone.l`, `Zygomatic bone.r` |
| Paired eye study | `Sclera.l`, `Sclera.r`, `Iris.l`, `Iris.r`, `Cornea.l`, `Cornea.r`, `Optic nerve (II).l`, `Optic nerve (II).r`, `Optic chiasm.l`, `Optic chiasm.r`, `Optic tract.l`, `Optic tract.r` |

The arch selector is **Aortic arch**, vascular, TA2 **4177**. The first Practice target is **Radial artery.l**, vascular, TA2 **4641**, left. Use the actual vessel group above for the arch study. A hierarchy fallback could include an entire region. Derive branch origins from the three branch meshes. Resolve the visible left ribs for the peel check from the active atlas. If a required target is missing, mark that scene unavailable before playback. Do not quietly substitute a different structure or award credit. Record every approved fallback.

### Visual acceptance targets for device review

- **Highest quality for the full presentation.** Load the highest available geometry per system before the clock starts. For the current experimental export prefer Macro where provided, then Ultra, then LOD0. The regular atlas uses LOD0 when higher levels are absent. Macro currently affects Liver and Stomach. Do not claim a Macro wrist. Resolve mounted levels, prewarm required materials and wait for worker decoding and GPU mounting. Keep quality fixed through the last capture. Do not transition from Perf to High mid-film.
- **Desktop** uses the actual browser aspect ratio, full-resolution drawing buffer, high tissue shading and a native perspective orbit. Fit the transformed bounds of the subject into the safe frame. Use a closer camera for detail. Do not translate a first-person rig, request an XR session, create a stereo pair or impose headset foveation. Support mouse or keyboard cancellation and avoid any HUD in the image.
- **VR** uses the existing immersive session and native stereo projections. Preserve physical tracking on top of scripted rig motion. Do not write poses into the tracked camera, force roll, move the horizon during a hold or resize the active XR framebuffer. Prefer object motion for large changes of scale. Keep fine studies about 0.8–1.2 m away as an initial framing target. Label any deliberate scale change. Let a seated viewer complete the full route. Test physical comfort, text depth and pacing on Quest 3.
- **Quality disclosure.** The current High XR profile uses LOD0 and keeps procedural micro-detail off. XR normally limits inspection overrides to drill-down systems. A maximum-detail demo needs an explicit temporary quality path. Record what the renderer actually used, including shader quality, buffer size, anti-aliasing and foveation. A prior Quest 3 benchmark measured 49.14 FPS in a High head close-up. This is a risk for live presentation. If the requested maximum profile cannot be sustained or loaded, offer a clearly named separate comfort edition or a desktop master. Never silently demote quality or mix those captures with the reference set.
- **Caption layout.** Use the Settings menu language (`uiLang`, EN or PL), frozen at start. Keep ordinary captions to a heading and at most two body lines. Use the local Mechanics fonts, a dark matte backing, a single accent line and a small scene counter. Do not crop Polish diacritics. Wait for fonts before measuring text. No typing animation or scrolling.
- **Prevent collisions.** Reserve a clean side column on wide desktop views and a bottom band on narrow views. Start with 6% outer margins. Frame the subject in the remaining space. In VR place a compact spatial caption beside or below the study at a comparable depth. Project the protected targets, pin and guide lines into both eyes. Choose a clear slot before fading in and keep it stable. If all slots collide, pull back or recompose before the hold. Avoid text chasing small head movements. Check the actual capture camera separately.
- **Recovery.** Snapshot the user's pose, detached parts, visibility, clipping, selections, overlays, history, camera or rig, desktop detail overrides, quality and UI. Suppress conflicting input and remote edits. Reject starts during a benchmark, active quiz or unfinished manipulation with a clear message. Restore on completion, cancellation, error and session end. Never overwrite saved preparations or preferences.

### Existing integration points

| Source | Reuse or inspect |
|---|---|
| `web/static/xr-benchmark.js` | XR session ownership, rig-relative motion, readiness, table framing, brush picks, restoration |
| `web/static/app.js`, `vr-logic.js` | Menu preferences, quality profiles, LOD queue, frame callbacks, remote-command guard |
| `web/static/anatomy-scene.js`, `dissection.js` | Desktop orbit, transformed bounds, visibility, anchored pins, detachment, clipping, split, spread and radial transforms |
| `web/static/vr-panels.js`, `vr-controls.js`, `vr-hands.js` | Start, cancel, clean view, lesson input and spatial text |
| `web/static/i18n.js`, `ui.js`, `quiz.js` | UI language and answer handling |
| `crates/av-server/src/` | Rust/Axum capture routes and bounded filesystem writes outside served assets |

## 5. Planned server capture and review contract

**Every Watch scene produces a captioned PNG on the server.** Also keep a clean companion PNG of that same rendered moment. Use one readback for both when possible. Keep the caption layer separate and composite it at the exact displayed coordinates and opacity. Capture the pin, guide and highlight in both variants. Exclude the cursor, controls, FPS counters, unrelated DOM, private notes and device camera imagery.

1. Before the run, let the server allocate a unique UTC timestamp directory with a random suffix. Show the run ID on the receipt. A proposed `POST /api/v1/demo-runs` route creates the run. Follow it with authenticated run-scoped uploads and a finalization request. Use a configured writable directory such as `logs/demo/`. Provide a persistent mount when deployed in a container.
2. On desktop, read the rendered frame at full drawing-buffer resolution while it is valid. An HTML caption will not appear in a WebGL-only readback. In VR use the live left-eye pose and projection at the cue, rendered to an application-owned target if necessary. Label the source accurately. This records the application's eye view before headset composition. For repeatable comparisons offer an additional fixed-aspect **reference camera** derived from the scripted pose, independent of physical head movement. If only that render is available, mark the eye capture missing. Never capture passthrough or treat a reference render as a live eye.
3. At the cue, verify nonempty pixels, the expected subject, no fade, required geometry, caption fit and visible pin where specified. Copy the frame before advancing. Encode and upload asynchronously with a bounded queue. Retry the same bytes with the same run, scene and variant ID. No silent loss, replacement or duplicate scene on a slow connection.
4. The server validates the run capability, scene allowlist, content type, PNG dimensions, decoded size and total run quota. Assign filenames server-side. Reject path traversal and conflicting overwrites. Write temporary files and rename atomically. Keep images private by default. A failed or cancelled run retains completed shots and a manifest marked incomplete. The receipt reports saved versus expected counts, missing IDs and retry options.
5. Present a local contact sheet with click-through to full-resolution pairs. Select a previous run and align by stable scene ID. Offer a wipe slider, a difference view and a notes field. Compare clean images for rendering and captioned images for composition. Separate incomparable results when presentation mode, language, aspect, dataset, quality, framing or capture source differs. Never automatically replace an approved baseline.

Example output, abbreviated. A successful quick run has 9 captioned and 9 clean PNGs. A successful full run has 16 of each.

```text
logs/demo/2026-12-27T14-05-09.382Z_7af24c/
  run.json
  captions.pl.vtt
  contact-sheet.html
  01-hall/
    captioned.png
    clean.png
    shot.json
  02-wrist/
    captioned.png
    clean.png
    shot.json
```

**Run metadata** includes pack and revision, playlist, presentationMode, source commit, atlas provenance and shard hashes, UTC times, language, device class, browser, renderer, chosen and actual quality, image dimensions, capture source, completion status and per-shot checksums. **Shot metadata** includes stable ID, sequence, intended and actual capture times, resolved structures, visible systems, clipping, pose, scale, camera transform and projection, caption text and rectangle, active detail levels, errors and fallbacks. Record enough information to replay one shot. Exclude account identifiers and room tracking data.

### What the reviewer should look for

- Check the contact sheet first. Can someone follow the story without reading the UI? Do the quick cut's four shortcuts preserve direction? Are any scenes blank, duplicated, too dark or framed from the wrong side?
- Check every image at 100%. Inspect the thin arteries at the wrist, the clavicle guide, ribs, split seam, pin tip, three vessel origins, eye pair, outer gallery figures and feet. Compare against each card's check. Inspect caption contrast, margins and Polish glyphs.
- Overlay the clean opening and closing frames. Compare the nine shared shots across editions with the same camera and rendering profile. For VR use the fixed reference camera for pixel comparisons and the eye view for readability and occlusion checks. Report each defect with run ID, scene ID, file, location, expected view and proposed fix.
- A still cannot demonstrate smoothness. Review the moves separately on desktop and physically on the headset. Check tracking, depth comfort, legibility, frame intervals and the capture hitch. Include cancellation during loading, a brush stroke, a split and an upload. Verify restoration and two simultaneous runs with distinct directories.

## 6. Future video master

Keep the shot clock, localized cues and camera paths independent of the live frame rate. Export WebVTT subtitles with actual cue times and a shot list. A future desktop export can step the same scene graph at fixed frame times, rendering a clean 16:9 image sequence with optional burned-in captions. At nominal duration a 60 FPS export would contain 5,400 frames for the quick cut and 14,400 for the full cut. Reuse the reference framing for a spectator view. Avoid live stereo capture and video encoding on the Quest during the presentation. Keep source attribution and the atlas licence report with any material prepared for publication.
