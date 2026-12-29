// Original study notes, version 1. References support selected relationships only.
// These are educational groups, independent of Blender parentage and spatial proximity.
const shoulder = "https://www.ncbi.nlm.nih.gov/books/NBK624287/";
const cuff = "https://www.kenhub.com/en/library/anatomy/the-rotator-cuff";
const knee = "https://www.kenhub.com/en/library/anatomy/popliteus-muscle";
const cards = [
  [
    "2457",
    "Helps start arm abduction",
    "Wspomaga rozpoczęcie odwodzenia ramienia",
    "Supraspinous fossa → greater tubercle",
    "Dół nadgrzebieniowy → guzek większy",
    [6411],
    [4599],
    [1143, 1180],
    shoulder,
  ],
  [
    "2458",
    "Rotates the arm externally",
    "Obraca ramię na zewnątrz",
    "Infraspinous fossa → greater tubercle",
    "Dół podgrzebieniowy → guzek większy",
    [6411],
    [4599, 4629],
    [1143, 1180],
    shoulder,
  ],
  [
    "2459",
    "Assists external rotation and adduction",
    "Wspomaga obrót zewnętrzny i przywodzenie ramienia",
    "Lateral scapular border → greater tubercle",
    "Brzeg boczny łopatki → guzek większy",
    [6440],
    [4599],
    [1143, 1180],
    shoulder,
  ],
  [
    "2460",
    "Rotates the arm internally",
    "Obraca ramię do wewnątrz",
    "Subscapular fossa → lesser tubercle",
    "Dół podłopatkowy → guzek mniejszy",
    [6428, 6429],
    [4627, 4630],
    [1143, 1180],
    shoulder,
  ],
  [
    "2665",
    "Helps initiate flexion from full knee extension",
    "Ułatwia rozpoczęcie zginania wyprostowanego kolana",
    "Lateral femoral condyle → posterior proximal tibia",
    "Kłykieć boczny kości udowej → tylna powierzchnia bliższego końca piszczeli",
    [6582],
    [4704, 4705, 4721],
    [1360, 1397, 1885],
    knee,
  ],
];
export function renderStudyCard(scene, ui, part, body, study) {
  const pl = ui.lang === "pl";
  const text = (en, polish) => (pl ? polish : en);
  const container = document.createElement("section");
  container.className = "av-section";
  const hier = body.querySelector("#inspector-hierarchy");
  if (hier) hier.before(container);
  else body.append(container);
  function add(tag, content) {
    const node = document.createElement(tag);
    node.textContent = content;
    container.append(node);
    return node;
  }
  function button(label, fn) {
    const b = add("button", label);
    b.className = "tm-btn tm-btn--sm";
    b.onclick = fn;
  }
  const all = [...scene.structuresById.values()];
  if ((part.laterality === "left" && part.bbox_max[0] < 0) ||
      (part.laterality === "right" && part.bbox_min[0] > 0)) {
    add("div", text("Check side · source label and position disagree.",
      "Sprawdź stronę · oznaczenie źródłowe i położenie są rozbieżne.")).style.color = "#ffac45";
  }
  if (study?.landmarks?.length) {
    const select = add("select", "");
    select.className = "tm-select";
    select.style.maxWidth = "100%";
    select.style.width = "100%";
    const title = text("Landmarks", "Punkty anatomiczne");
    select.setAttribute("aria-label", title);
    select.add(new Option(title + " · " + study.landmarks.length, "-1"));
    study.landmarks.forEach((mark, i) => select.add(new Option((pl && mark.name_pl) || mark.name_en, i)));
    select.value = String(scene.studyOverlay.landmark);
    select.onchange = () => scene.studyOverlay.mark(part, study, Number(select.value), ui.lang);
  }
  if (study?.action) {
    const actions = { Abductor: "odwodzenie", Adductor: "przywodzenie", Extension: "prostowanie",
      Flexion: "zginanie", "External rotation": "rotacja zewnętrzna", "Flexion fingers": "zginanie palców",
      "Internal rotator": "rotacja wewnętrzna", Levator: "unoszenie", Depressor: "obniżanie",
      "Orbicularis/Constrictor": "zwieranie", "Extensor extremities": "prostowanie kończyn",
      Biarticular: "dwustawowy", "Extension hand/foot": "prostowanie ręki lub stopy",
      "Flexion hand/foot": "zginanie ręki lub stopy", Ingestion: "pobieranie pokarmu",
      Phonation: "fonacja", Masticator: "żucie" };
    add("div", text("Source group", "Grupa w źródle") + " · " + (pl ? actions[study.action] ?? study.action : study.action));
  }
  if (study?.nerves?.length) {
    const active = scene.studyOverlay?.mode === "nerves";
    button(active ? text("Close nerve view", "Zamknij widok nerwów") :
      text("Trace nerves", "Podświetl nerwy"),
      () => scene.studyOverlay.toggle(part, study, "nerves"));
    if (active) {
      add("div", study.nerves.map(id => ui.formatName(scene.structuresById.get(id))).join(", "));
      add("small", text("Source groups may include parent nerves.", "Grupy źródłowe mogą obejmować pnie nerwowe."));
    }
  }
  if (study?.attachments?.length) {
    const active = scene.studyOverlay?.mode === "attachments";
    button(active ? text("Close attachment view", "Zamknij przyczepy") :
      text("Show attachments", "Pokaż przyczepy"),
      () => scene.studyOverlay.toggle(part, study, "attachments"));
    if (active) {
      for (const origin of [true, false]) {
        const bones = new Set(study.attachments.filter(p => p.origin === origin).map(p => p.bone));
        if (!bones.size) continue;
        const label = origin ? text("Origin", "Przyczep początkowy") : text("Insertion", "Przyczep końcowy");
        const names = [...bones].map(id => ui.formatName(scene.structuresById.get(id)));
        add("div", label + " · " + names.join(", ")).style.color = origin ? "#ffac45" : "#34e6c6";
      }
    }
  }
  const pair = all.find(
    (p) =>
      p.za_name === part.za_name.replace(/\.([lr])$/, (_, s) => (s === "l" ? ".r" : ".l")) &&
      p.id !== part.id,
  );
  if (pair || scene.state.compareIds)
    button(
      scene.state.compareIds ? text("Show all", "Pokaż wszystkie") : text("Compare L / R", "Porównaj L / P"),
      () => {
        scene.state.compareIds = scene.state.compareIds ? null : new Set([part.id, pair.id]);
        scene.applyVisibilityAndHighlights();
        if (scene.state.compareIds) {
          const T = scene.THREE,
            box = new T.Box3();
          for (const p of [part, pair])
            box.union(
              new T.Box3(new T.Vector3(...p.bbox_min), new T.Vector3(...p.bbox_max)).applyMatrix4(
                scene.getStructureWorldMatrix(p.id),
              ),
            );
          box.getCenter(scene.orbit.goalTarget);
          scene.orbit.goalDistance = Math.max(0.35, box.getSize(new T.Vector3()).length() * 1.8);
        }
        scene.callbacks.onSelect(part.id);
      },
    );
  if (part.name_pl === part.name_la)
    add("small", "PL = LA · " + text("translation unconfirmed", "tłumaczenie niepotwierdzone"));
  const code = String(part.ta2_code);
  if (study?.wikipedia) {
    try {
      const link = new URL(study.wikipedia);
      const lang = link.hostname.split(".")[0];
      if (["en", "fr", "pl"].includes(lang) && link.origin === "https://" + lang + ".wikipedia.org" &&
          link.pathname.startsWith("/wiki/") && !link.username && !link.password) {
        const title = decodeURIComponent(link.pathname.slice(6)).replaceAll("_", " ");
        const a = add("a", "Wikipedia · " + lang.toUpperCase() + " · " + title + " ↗");
        a.className = "av-reading-link";
        a.href = link.href;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
    } catch { /* An invalid source link must not prevent the study card from rendering. */ }
  }
  const card = cards.find((c) => c[0] === code);
  const related = cards.filter((c) => [...c[5], ...c[6], ...c[7]].includes(Number(code)));
  if (!card && !related.length) return;
  add("strong", text("Study links · selected examples", "Powiązania · wybrane przykłady")).className =
    "av-label";
  const group = new Set([part.id]);
  function links(title, codes) {
    const entries = codes
      .map((c) => all.find((p) => p.ta2_code === String(c) && p.laterality === part.laterality))
      .filter(Boolean);
    if (!entries.length) return;
    add("small", title);
    for (const entry of entries) {
      group.add(entry.id);
      button(ui.formatName(entry), () => {
        scene.state.compareIds = null;
        scene.state.isolatedId = null;
        scene.state.systemVisible.set(entry.system_id, true);
        scene.state.hiddenIds.delete(entry.id);
        scene.applyVisibilityAndHighlights();
        scene.selectStructure(entry.id, { focusCamera: true });
      });
    }
  }
  if (card) {
    add("div", card[pl ? 2 : 1]);
    add("div", card[pl ? 4 : 3]);
    links(text("Innervation", "Unerwienie"), card[5]);
    links(text("Arterial supply", "Unaczynienie"), card[6]);
    links(text("Related structures", "Struktury powiązane"), card[7]);
  } else
    links(
      text("Related muscles", "Powiązane mięśnie"),
      related.map((c) => c[0]),
    );
  button(text("Show this group", "Pokaż grupę"), () => {
    scene.state.compareIds = group;
    scene.applyVisibilityAndHighlights();
    scene.callbacks.onSelect(part.id);
  });
  const sources = new Set(card ? [card[8]] : related.map((c) => c[8]));
  if (sources.has(shoulder)) sources.add(cuff);
  for (const url of sources) {
    const a = add(
      "a",
      url === shoulder
        ? "NCBI · Rotator cuff"
        : url === knee
          ? "Kenhub · Popliteus"
          : "Kenhub · Rotator cuff",
    );
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.style.color = "#66ced6";
  }
}
