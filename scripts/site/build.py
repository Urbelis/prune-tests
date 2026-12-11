import re
from dataclasses import dataclass
from html import escape
from html.parser import HTMLParser
from math import isqrt, sqrt
from pathlib import Path
from shutil import copyfile
from textwrap import indent


MINIMUM_CUTS = 3
REPORT_PREFIX = "https://github.com/Urbelis/prune-tests/"


@dataclass
class Case:
    cuts: int
    attributes: dict
    report: str = ""

    @property
    def name(self):
        return self.attributes.get("data-project", "")


class Showcase(HTMLParser):
    def __init__(self):
        super().__init__()
        self.container = None
        self.depth = 0
        self.found = False
        self.cases = {}
        self.current = None
        self.markers = []

    def handle_comment(self, data):
        if self.depth and data.strip() in ("leaderboard:start", "leaderboard:end"):
            self.markers.append(data.strip())

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if attributes.get("id") == "showcase":
            if self.found:
                raise ValueError('Use exactly one id="showcase" on the homepage.')
            self.found = True
            self.container = tag
        if tag == self.container:
            self.depth += 1
        if self.depth and tag == "article":
            case_id = attributes.get("id")
            if not case_id or case_id in self.cases:
                raise ValueError("Give each showcase article a unique ID.")
            count = attributes.get("data-pruned") or ""
            if not re.fullmatch(r"[1-9][0-9]*", count):
                raise ValueError(f'Set data-pruned on "{case_id}" to its positive number of verified removals.')
            self.current = Case(int(count), attributes)
            self.cases[case_id] = self.current
        elif tag == "a" and self.current and not self.current.report:
            url = attributes.get("href", "")
            if url.startswith(REPORT_PREFIX):
                self.current.report = url

    def handle_endtag(self, tag):
        if tag == "article":
            self.current = None
        if tag == self.container:
            self.depth -= 1
            if self.depth == 0:
                self.container = None


def pyramid_rows(count):
    height = (isqrt(8 * count + 1) - 1) // 2
    extra = count - height * (height + 1) // 2
    return [width + (width > height - extra) for width in range(1, height + 1)]


def pyramid_column(label, count, rows, kept_rows):
    courses = []
    for width, kept in zip(rows, kept_rows, strict=True):
        left = (width - kept) // 2
        cut = '<i class="pyr-cut"></i>'
        tiles = cut * left + '<i></i>' * kept + cut * (width - kept - left)
        courses.append(f'<div class="pyr-course">{tiles}</div>')
    return f'''<div class="pyr-column">
            <div class="pyr-stack" aria-hidden="true">{"".join(courses)}</div>
            <div class="pyr-caption"><span>{label}</span><b>{count}</b></div>
          </div>'''


def render_pyramids(name, before, cuts):
    after = before - cuts
    original = pyramid_rows(before)
    remaining = pyramid_rows(after)
    # Align retained rows with the base of the original stack.
    aligned = [0] * (len(original) - len(remaining)) + remaining
    return f'''<figure class="pyr-pair" role="img" aria-label="{name}: {before} passing tests before, {after} after. Each tile is one test. {cuts} pruned.">
          <div class="pyr-drawing" style="--max-columns:{original[-1]}">
            {pyramid_column("Before", before, original, aligned)}
            <span class="pyr-arrow" aria-hidden="true">→</span>
            {pyramid_column("After", after, remaining, remaining)}
          </div>
          <figcaption class="pyr-legend"><i aria-hidden="true"></i>{cuts} tests pruned</figcaption>
        </figure>'''


def render_runtime_pyramids(suite, percent):
    remaining = 100 - float(percent)
    if not 0 <= remaining <= 100:
        raise ValueError("The runtime saving must be between 0 and 100 percent.")
    columns = []
    for label, share in (("Before", 100), ("After", remaining)):
        # Scale both dimensions so the triangle's area represents relative runtime.
        columns.append(f'''<div class="pyr-column">
          <div class="pyr-runtime" style="--scale:{sqrt(share / 100):.6f}"></div>
          <div class="pyr-caption"><span>{label}</span><b>{share:g}%</b></div>
        </div>''')
    return f'''<figure class="pyr-pair" role="img" aria-label="Full {suite} runtime: {remaining:g}% of the original after pruning.">
          <figcaption class="lb-scope">Full {suite} runtime</figcaption>
          <div class="pyr-drawing" aria-hidden="true">
            {columns[0]}<span class="pyr-arrow">→</span>{columns[1]}
          </div>
        </figure>'''


def render_entry(case, scale, expanded):
    if not case.name or not case.report:
        raise ValueError(f'Give ranked case "{case.attributes["id"]}" a data-project name and a link to its public report.')
    attrs = case.attributes
    name = escape(case.name)
    before = attrs.get("data-before")
    counts = ""
    if before is not None:
        if not before.isdecimal() or int(before) < case.cuts:
            raise ValueError(f'Set data-before on "{case.name}" to the original number of tests.')
        counts = render_pyramids(name, int(before), case.cuts)
    rate = "–"
    timing = ""
    spoken_rate = ", no paired timing"
    timing_fields = ["data-" + field for field in ("time-saved", "time-before", "time-after", "pairs")]
    if "data-runtime-index" in attrs:
        suite = escape(attrs["data-runtime-index"])
        percent = attrs.get("data-time-saved", "")
        pairs = attrs.get("data-pairs", "")
        if not suite or not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", percent) or not re.fullmatch(r"[1-9][0-9]*", pairs):
            raise ValueError("An indexed runtime needs a suite, percentage saved, and paired run count.")
        counts = render_runtime_pyramids(suite, percent)
        rate = f'{percent}%<small>{suite}</small>'
        spoken_rate = f", {percent} percent less median runtime for the full {suite} suite"
        timing = f'<p class="lb-method">Median of {pairs} paired runs</p>'
    elif any(field in attrs for field in timing_fields):
        if not all(attrs.get(field) for field in timing_fields):
            raise ValueError(f'Include the median times, percentage saved, and number of pairs for "{case.name}".')
        percent, original, pruned, pairs = (escape(attrs[field]) for field in timing_fields)
        rate = f"{percent}%"
        spoken_rate = f", {percent} percent less median runtime"
        timing = f'''<p class="lb-timing"><strong>{original} s → {pruned} s</strong></p>
          <p class="lb-method">Median of {pairs} paired local runs</p>'''
    scope = f'<p class="lb-scope">{escape(attrs["data-scope"])}</p>' if attrs.get("data-scope") else ""
    proof = f'<p class="lb-proof">{escape(attrs["data-proof"])}</p>' if attrs.get("data-proof") else ""
    return f'''<details class="lb-entry" name="ranked-projects"{" open" if expanded else ""}>
        <summary class="lb-row lb-grid" aria-label="{name}, {case.cuts} tests pruned{spoken_rate}">
          <span class="lb-project">{name}</span>
          <span class="lb-plot"><i class="lb-fill" style="width:{100 * case.cuts / scale:.4f}%"></i><b>{case.cuts}</b></span>
          <span class="lb-rate">{rate}</span>
        </summary>
        <aside class="lb-card" id="score-{escape(attrs["id"])}" aria-label="{name} case study">
          <h3>{name}</h3>{scope}
          {counts}
          {timing}
          {proof}
          <a class="lb-card-link" tabindex="0" href="{escape(case.report)}">Case study <span aria-hidden="true">↗</span></a>
        </aside>
      </details>'''


def render_leaderboard(cases):
    ranked = sorted((case for case in cases if case.cuts >= MINIMUM_CUTS), key=lambda case: (-case.cuts, case.name.casefold()))
    section = f'<p>No projects have reached the {MINIMUM_CUTS}-test minimum yet.</p>'
    if ranked:
        scale = ((ranked[0].cuts + 9) // 10) * 10
        rows = "\n      ".join(render_entry(case, scale, case is ranked[0]) for case in ranked)
        missing = " A dash means no paired timing." if any("data-time-saved" not in case.attributes for case in ranked) else ""
        section = f'''<div class="lb-split">
    <div class="lb-chart">
      <div class="lb-chart-head lb-grid"><span>Project</span><span>Tests pruned</span><span>Median time saved</span></div>
      <div class="lb-projects" role="group" aria-label="Projects by tests pruned">
      {rows}
      </div>
      <p class="lb-footnote">Minimum {MINIMUM_CUTS} cuts per project. Timings cover the tested files.{missing}</p>
    </div>
  </div>'''
    noun = "project" if len(ranked) == 1 else "projects"
    return f'''<div class="lb-board shell">
  <header class="lb-heading"><h2>Pruning leaderboard</h2><p><strong>{sum(case.cuts for case in ranked)}</strong> cuts across <strong>{len(ranked)}</strong> {noun}</p></header>
  {section}
</div>'''


homepage = Path("public/index.html")
html = homepage.read_text()
showcase = Showcase()
showcase.feed(html)
showcase.close()
if not showcase.cases or showcase.depth:
    raise ValueError("Include at least one case inside a complete showcase section.")

counter = f'<span id="pruned-count">{sum(case.cuts for case in showcase.cases.values())}</span>'
updated, matches = re.subn(r'<span id="pruned-count">[0-9]+</span>', counter, html)
if matches != 1:
    raise ValueError('Use exactly one <span id="pruned-count"> with a whole number.')
start, end = "<!-- leaderboard:start -->", "<!-- leaderboard:end -->"
if showcase.markers != ["leaderboard:start", "leaderboard:end"] or updated.count(start) != 1 or updated.count(end) != 1:
    raise ValueError("Keep one pair of leaderboard markers inside the showcase.")
prefix, rest = updated.split(start)
_, suffix = rest.split(end)
lines = render_leaderboard(showcase.cases.values()).splitlines()
board = indent("\n".join(line for line in lines if line.strip()), "      ")
updated = f"{prefix}{start}\n{board}\n      {end}{suffix}"
if updated != html:
    homepage.write_text(updated)
for name in ("PRIVACY.md", "TERMS.md"):
    copyfile(name, homepage.parent / name)
