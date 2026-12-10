(() => {
  function revealArchiveCase() {
    const target = document.getElementById(location.hash.slice(1));
    const archive = target?.closest(".lb-stories");
    if (archive && !archive.open) {
      archive.open = true;
      requestAnimationFrame(() => target.scrollIntoView());
    }
  }

  window.addEventListener("hashchange", revealArchiveCase);
  revealArchiveCase();

  const projects = document.querySelector(".lb-projects");
  if (!projects) return;

  const split = projects.closest(".lb-split");
  const rows = Array.from(projects.querySelectorAll(".lb-entry"), entry => {
    const summary = entry.querySelector("summary");
    const card = entry.querySelector(".lb-card");
    const label = document.createElement("label");
    label.className = summary.className;

    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "leaderboard-project";
    radio.className = "lb-radio";
    radio.setAttribute("aria-controls", card.id);
    const accessibleName = summary.getAttribute("aria-label");
    if (accessibleName) radio.setAttribute("aria-label", accessibleName);
    return {entry, summary, card, label, radio};
  });
  if (!rows.length) return;

  const wide = matchMedia("(min-width: 761px)");
  function showSelected() {
    for (const {radio, card} of rows) card.hidden = !radio.checked;
  }

  function adjustLayout() {
    const focus = document.activeElement;
    if (wide.matches) {
      const current = rows.find(row => row.entry.open) || rows[0];
      projects.setAttribute("role", "radiogroup");
      for (const {entry, summary, card, label, radio} of rows) {
        label.append(radio, ...summary.childNodes);
        entry.replaceWith(label);
        split.append(card);
      }
      current.radio.checked = true;
      showSelected();
      split.classList.add("lb-wide");
      if (rows.some(row => row.summary === focus)) current.radio.focus({preventScroll: true});
    } else if (split.classList.contains("lb-wide")) {
      split.classList.remove("lb-wide");
      projects.setAttribute("role", "group");
      for (const {entry, summary, card, label, radio} of rows) {
        radio.remove();
        summary.append(...label.childNodes);
        entry.open = radio.checked;
        card.hidden = false;
        entry.append(card);
        label.replaceWith(entry);
        if (focus === radio) summary.focus({preventScroll: true});
      }
    }
    if (focus?.isConnected && focus.closest(".lb-card")) focus.focus({preventScroll: true});
  }

  projects.addEventListener("change", event => {
    if (event.target.matches(".lb-radio")) showSelected();
  });
  projects.addEventListener("keydown", event => {
    if (!event.target.matches(".lb-radio") || (event.key !== "Home" && event.key !== "End")) return;
    event.preventDefault();
    const row = event.key === "Home" ? rows[0] : rows[rows.length - 1];
    row.radio.focus();
    row.radio.click();
  });

  wide.addEventListener("change", adjustLayout);
  adjustLayout();
})();
