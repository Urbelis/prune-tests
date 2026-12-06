"""Runnable examples of what a smaller test suite can still detect."""

from io import BytesIO
import unittest
from xml.etree import ElementTree
from zipfile import ZipFile


class PruningExamples(unittest.TestCase):
    def assert_detects(self, suite, faults, expected):
        self.assertTrue(suite(None), "The checks must pass before introducing a fault")
        detected = {fault for fault in faults if not suite(fault)}
        self.assertEqual(detected, set(expected))

    def test_audio_encoder_parameter_combinations(self):
        frames = {
            (2, "big"): "1234", (2, "little"): "3412",
            (3, "big"): "001234", (3, "little"): "341200",
        }

        def stream(width, order, fault):
            if (width, order) == fault:
                order = "little" if order == "big" else "big"
            return (0x1234).to_bytes(width, order)

        def export(width, order, fault):
            return b"PCM:" + stream(width, order, fault)

        def check_exports(fault):
            return all(export(width, order, fault) == b"PCM:" + bytes.fromhex(frame)
                       for (width, order), frame in frames.items())

        def check_stream(modes, fault):
            return all(stream(width, order, fault).hex() == frames[width, order]
                       for width, order in modes)

        narrow_modes = [(2, "big"), (2, "little")]
        self.assert_detects(check_exports, frames, frames)
        self.assert_detects(lambda fault: check_stream(narrow_modes, fault), frames, narrow_modes)
        self.assert_detects(lambda fault: check_stream(frames, fault), frames, frames)

    def test_missing_typeface_inherits_the_document_setting(self):
        def typeface(paragraph, document_font, fault):
            default = "Book" if fault == "fixed default" else document_font
            return paragraph.get("typeface", default)

        def check_render(fault):
            paragraph = ElementTree.Element("p", font=typeface({}, "Mono", fault))
            output = ElementTree.tostring(paragraph)
            return ElementTree.fromstring(output).get("font") == "Mono"

        def check_explicit(fault):
            return typeface({"typeface": "Mono"}, "Mono", fault) == "Mono"

        def check_inherited(fault):
            return typeface({}, "Mono", fault) == "Mono"

        faults = ["fixed default"]
        self.assert_detects(check_render, faults, faults)
        self.assert_detects(check_explicit, faults, [])
        self.assert_detects(check_inherited, faults, faults)

    def test_preview_refetches_the_document_after_reload(self):
        target = ("GET", "/preview")
        fixture = {"title": "Field notes"}

        def run(fault, *, check_reload, compare_reply):
            requests = []

            def fetch(method, path):
                # The stub supplies the response for every request.
                requests.append((method, path))
                return 200, fixture.copy()

            def render(response):
                return "" if fault == "wrong visible title" else response[1]["title"]

            first = fetch(*target)
            displayed_title = render(first)
            if displayed_title != "Field notes":
                return False
            if not check_reload:
                return target in requests

            before_reload = len(requests)
            if fault == "wrong method":
                fetch("POST", "/preview")
            elif fault == "wrong endpoint":
                fetch("GET", "/summary")
            elif fault != "cached page":
                reply = fetch(*target)
                if compare_reply and (reply[0] != 200 or reply[1] != fixture):
                    return False
            return target in requests[before_reload:]

        faults = ["cached page", "wrong method", "wrong endpoint", "wrong visible title"]
        for compare_reply in (True, False):
            with self.subTest(compare_reply=compare_reply):
                self.assert_detects(
                    lambda f: run(f, check_reload=True, compare_reply=compare_reply), faults, faults
                )
        self.assert_detects(
            lambda f: run(f, check_reload=False, compare_reply=False), faults, ["wrong visible title"]
        )

    def test_move_spelling_rules_and_keep_one_packaged_score(self):
        syllables = {"C": "do", "D": "re", "E": "mi", "F": "fa"}
        faults = [*syllables, "wrong archive member"]

        def pronounce(note, fault):
            scale = ("do", "re", "mi", "fa", "sol", "la", "ti")
            return "?" if fault == note else scale["CDEFGAB".index(note)]

        def export(note, fault):
            output = BytesIO()
            filename = "draft.txt" if fault == "wrong archive member" else "score.txt"
            with ZipFile(output, "w") as archive:
                archive.writestr(filename, pronounce(note, fault))
            return output.getvalue()

        def run(packaged_notes, fault):
            results = []
            exports = 0
            for note, expected in syllables.items():
                if note in packaged_notes:
                    with ZipFile(BytesIO(export(note, fault))) as archive:
                        results.append("score.txt" in archive.namelist()
                                       and archive.read("score.txt").decode() == expected)
                    exports += 1
                else:
                    results.append(pronounce(note, fault) == expected)
            return all(results), len(results), exports

        self.assert_detects(lambda fault: run(syllables, fault)[0], faults, faults)
        self.assert_detects(lambda fault: run(set(), fault)[0], faults, syllables)
        self.assert_detects(lambda fault: run({"D"}, fault)[0], faults, faults)
        self.assertEqual(run(syllables, None), (True, 4, 4))
        self.assertEqual(run({"D"}, None), (True, 4, 1))


if __name__ == "__main__":
    unittest.main()
