import re
from html.parser import HTMLParser
from pathlib import Path
from shutil import copyfile


class Showcase(HTMLParser):
    def __init__(self):
        super().__init__()
        self.container = None
        self.depth = 0
        self.found = False
        self.counts = {}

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
            case = attributes.get("id")
            if not case or case in self.counts:
                raise ValueError("Give each showcase article a unique ID.")
            count = attributes.get("data-pruned") or ""
            if not re.fullmatch(r"[1-9][0-9]*", count):
                raise ValueError(f'Set data-pruned on "{case}" to its positive number of verified removals.')
            self.counts[case] = int(count)

    def handle_endtag(self, tag):
        if tag == self.container:
            self.depth -= 1
            if self.depth == 0:
                self.container = None


homepage = Path("public/index.html")
html = homepage.read_text()
showcase = Showcase()
showcase.feed(html)
showcase.close()
if not showcase.counts or showcase.depth:
    raise ValueError("Include at least one case inside a complete showcase section.")

counter = f'<span id="pruned-count">{sum(showcase.counts.values())}</span>'
updated, matches = re.subn(r'<span id="pruned-count">[0-9]+</span>', counter, html)
if matches != 1:
    raise ValueError('Use exactly one <span id="pruned-count"> with a whole number.')
if updated != html:
    homepage.write_text(updated)
for name in ("PRIVACY.md", "TERMS.md"):
    copyfile(name, homepage.parent / name)
