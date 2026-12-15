"""uv run --group bench python -m bench <command>

  fixtures-bimdown    write the BimDown fixture (the others stay as they are)
  fixtures            rebuild the two starting models (only on purpose: it changes the checksums)
  count               prompt tokens per format and model (free)
  run [options]       call the models; see --help
  report <results>    write the Markdown report for a results file
"""

import argparse

from . import fixtures, report, runner


def main():
    p = argparse.ArgumentParser(prog="bench")
    p.add_argument("--suite", choices=sorted(fixtures.SUITES), default="terraced-house")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("fixtures")
    sub.add_parser("fixtures-bimdown", help="write the BimDown fixture and its checksum; the others stay as they are")
    sub.add_parser("count")
    r = sub.add_parser("run")
    r.add_argument("--models", nargs="+", default=runner.MODELS)
    r.add_argument("--formats", nargs="+", default=["oebf", "ifc"], help="oebf, oebf-patch, ifc, bimdown")
    r.add_argument("--tasks", nargs="+")
    r.add_argument("--runs", type=int, default=3)
    r.add_argument("--max-tokens-total", type=int, required=True, help="stop once this many tokens are used in all")
    r.add_argument("--backend", choices=["api", "cli"], default="api", help="api: ANTHROPIC_API_KEY; cli: claude -p on your login")
    r.add_argument("--workers", type=int, default=1)
    r.add_argument("--resume", help="an earlier results file: run only what it lacks, and append to it")
    rep = sub.add_parser("report")
    rep.add_argument("results")
    rep.add_argument("-o", "--output")
    a = p.parse_args()
    fixtures.use(a.suite)
    if a.cmd == "fixtures":
        print(fixtures.build())
    elif a.cmd == "fixtures-bimdown":
        print(fixtures.build_bimdown())
    elif a.cmd == "count":
        for (model, fmt), n in runner.count_prompt_tokens().items():
            print(f"{model:20} {fmt:4} {n:,}")
    elif a.cmd == "run":
        print(runner.run(a.models, a.formats, a.tasks, a.runs, a.max_tokens_total, backend=a.backend, workers=a.workers, resume=a.resume))
    elif a.cmd == "report":
        text = report.markdown(a.results)
        if a.output:
            open(a.output, "w").write(text)
        print(text)


main()
