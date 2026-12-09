"""Grade the saved answers in a rubric-correction record using fresh sessions."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import review


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('record', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    record = json.loads(args.record.read_text())
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=False)
    auth = Path(os.environ.get('CODEX_HOME', Path.home() / '.codex')) / 'auth.json'
    model = record['model']
    cli = subprocess.check_output(['codex', '--version'], text=True).strip()
    judge_hash = hashlib.sha256(review.GRADE.encode()).hexdigest()
    runner_hash = hashlib.sha256(Path(review.__file__).read_bytes()).hexdigest()
    if (judge_hash != record['judge_prompt_sha256'] or runner_hash != record['review_runner_sha256']
            or cli != record['codex']):
        raise ValueError('The grading runner, judge prompt, or Codex version differs from the correction record.')

    def grade(pair):
        version, rubric = pair
        answers = record['answers'][version]
        hidden = {}
        for case_id, case in record['cases'].items():
            answer = answers[case_id]
            hidden[answer['id']] = {'task':case['task'], 'decision':case['expected_action'],
                                    'rubric':case['rubrics'][rubric], 'answer':answer, 'observed_native_reports':[]}
        with tempfile.TemporaryDirectory() as work:
            marks = review.session(Path(work), out / f'{version}-{rubric}', model, review.GRADE + '\n' + json.dumps(hidden),
                                   True, hidden, auth)
        scored = {}
        for case_id, answer in answers.items():
            mark = marks[answer['id']]
            scored[case_id] = {'raw_grade': mark, 'score': review.grade_result({'id':case_id}, answer, mark, set())}
        return version, rubric, scored

    scores = {}
    jobs = [(version, rubric) for version in record['answers'] for rubric in ('original', 'corrected')]
    with ThreadPoolExecutor(max_workers=review.WORKERS) as pool:
        for version, rubric, scored in pool.map(grade, jobs):
            scores.setdefault(version, {})[rubric] = scored
    review.write(out / 'grades.json', scores)
    print(out / 'grades.json')


if __name__ == '__main__':
    main()
