import re
from dataclasses import dataclass
from html import escape
from html.parser import HTMLParser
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


def render_entry(case, scale):
    if not case.name or not case.report:
        raise ValueError(f'Give ranked case "{case.attributes["id"]}" a data-project name and a link to its public report.')
    attrs = case.attributes
    name = escape(case.name)
    before = attrs.get("data-before")
    counts = ""
    if before is not None:
        if not before.isdecimal() or int(before) < case.cuts:
            raise ValueError(f'Set data-before on "{case.name}" to the original number of tests.')
        counts = f'''<div class="lb-run">
            <div><span>Before</span><strong>{int(before)}</strong></div><b aria-hidden="true">→</b>
            <div><span>After</span><strong>{int(before) - case.cuts}</strong></div><span class="lb-run-unit">tests</span>
          </div>'''
    rate = "–"
    timing = ""
    spoken_rate = ""
    timing_fields = ["data-" + field for field in ("time-saved", "time-before", "time-after", "pairs")]
    if any(field in attrs for field in timing_fields):
        if not all(attrs.get(field) for field in timing_fields):
            raise ValueError(f'Include the median times, percentage saved, and number of pairs for "{case.name}".')
        percent, original, pruned, pairs = (escape(attrs[field]) for field in timing_fields)
        rate = f"{percent}%"
        spoken_rate = f", {percent} percent less median runtime"
        timing = f'''<p class="lb-timing"><strong>{rate}</strong> less time</p>
          <p class="lb-method">Median of {pairs} paired local runs<br>{original} s → {pruned} s</p>'''
    scope = f'<p class="lb-scope">{escape(attrs["data-scope"])}</p>' if attrs.get("data-scope") else ""
    proof = f'<p class="lb-proof">{escape(attrs["data-proof"])}</p>' if attrs.get("data-proof") else ""
    return f'''<details class="lb-entry" name="ranked-projects">
        <summary class="lb-row lb-grid" aria-label="{name}, {case.cuts} tests pruned{spoken_rate}">
          <span class="lb-project">{name}</span>
          <span class="lb-plot"><i class="lb-fill" style="width:{100 * case.cuts / scale:.4f}%"></i><b>{case.cuts}</b></span>
          <span class="lb-rate">{rate}</span>
        </summary>
        <aside class="lb-card" id="score-{escape(attrs["id"])}" aria-label="{name} case study">
          <div class="lb-card-top"><span class="lb-chip-line"></span>Case study</div>
          <h3>{name}</h3>{scope}
          {counts}
          {timing}
          {proof}
          <a class="lb-card-link" tabindex="0" href="{escape(case.report)}">Read the case study <span aria-hidden="true">↗</span></a>
        </aside>
      </details>'''


def render_leaderboard(cases):
    ranked = sorted((case for case in cases if case.cuts >= MINIMUM_CUTS), key=lambda case: (-case.cuts, case.name.casefold()))
    section = f'<p>No projects have reached the {MINIMUM_CUTS}-test minimum yet.</p>'
    if ranked:
        scale = ((ranked[0].cuts + 9) // 10) * 10
        rows = "\n      ".join(render_entry(case, scale) for case in ranked)
        missing = " A dash means no paired timing was published." if any("data-time-saved" not in case.attributes for case in ranked) else ""
        section = f'''<div class="lb-split">
    <div class="lb-chart">
      <div class="lb-chart-head lb-grid"><span>Select a project</span><span>Tests pruned</span><span>Time saved<sup>*</sup></span></div>
      <div class="lb-projects" role="group" aria-label="Projects by tests pruned">
      {rows}
      </div>
      <p class="lb-footnote">Projects qualify with at least {MINIMUM_CUTS} tests pruned. <br>* Time saved compares median runtime for the tested files.{missing}</p>
    </div>
  </div>'''
    noun = "project" if len(ranked) == 1 else "projects"
    return f'''<div class="lb-board shell">
  <header class="lb-heading"><h2>Pruning leaderboard</h2><p><strong>{sum(case.cuts for case in ranked)}</strong> tests pruned across <strong>{len(ranked)}</strong> ranked {noun}</p></header>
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
board = indent(render_leaderboard(showcase.cases.values()), "      ")
updated = f"{prefix}{start}\n{board}\n      {end}{suffix}"
if updated != html:
    homepage.write_text(updated)
for name in ("PRIVACY.md", "TERMS.md"):
    copyfile(name, homepage.parent / name)
