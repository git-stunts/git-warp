"""Read-only Axio external-review experiment. Never use its exit status as a check.

Run from a trusted checkout with Python 3.10+, gh and axio on PATH:
    python3 scripts/ci/axio_review.py 1524 ./capture-1524
Axio reference: flyingrobots/axio@1897c00fcff20c6a11cd67773a605071e100749f
The output directory must be new. A completed negative evaluation also exits zero.
"""
import argparse
import json
import re
import subprocess
import time
from pathlib import Path

REPO = "git-stunts/git-warp"
OWNER = 1207477
BOT = 136622811
LOGIN = "coderabbitai[bot]"


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def api(path):
    return json.loads(subprocess.check_output(
        ["gh", "api", "--hostname", "github.com", "--method", "GET", path],
        timeout=30,
    ))


def capture(number):
    endpoint = f"repos/{REPO}/pulls/{number}"
    pr = api(endpoint)
    require(pr["number"] == number and pr["state"] == "open", "need an open PR")
    require(pr["base"]["repo"]["full_name"] == REPO and pr["base"]["ref"] == "main",
            "unexpected repository or target")
    require(pr["mergeable"] is True, "no current merge candidate")
    author = pr["user"]["id"]
    require(type(author) is int and author > 0, "missing author")
    subject = dict(repository=REPO, pull_request=number, target="main",
                   base=pr["base"]["sha"], head=pr["head"]["sha"],
                   integration=pr["merge_commit_sha"])
    for key in ("base", "head", "integration"):
        require(re.fullmatch("[a-f0-9]{40}", subject[key]), "invalid SHA")

    reviews = []
    seen = set()
    for page in range(1, 21):
        rows = api(f"{endpoint}/reviews?per_page=100&page={page}")
        require(isinstance(rows, list) and len(rows) <= 100, "bad page")
        for row in rows:
            rid = row["id"]
            require(type(rid) is int and rid > 0 and rid not in seen, "bad review id")
            seen.add(rid)
            user = row["user"]
            require(user and user.get("id"), "unknown reviewer")
            if user["id"] != BOT and user["login"] != LOGIN:
                continue
            require((user["id"], user["login"], user["type"]) == (BOT, LOGIN, "Bot"),
                    "inconsistent CodeRabbit identity")
            require(re.fullmatch("[a-f0-9]{40}", row["commit_id"]), "missing review head")
            if row["commit_id"] == subject["head"]:
                reviews.append({k: row[k] for k in ("id", "state", "submitted_at", "commit_id")})
        if len(rows) < 100:
            return dict(subject=subject, author=author, reviewer=BOT, reviews=reviews)
    raise ValueError("review pagination exceeded pilot limit")


def bundle(snapshot, tick):
    subject = snapshot["subject"]
    author = snapshot["author"]
    owner = author == OWNER
    required = ["author"] if owner else ["author", "review"]
    trusted = {"author": ["github-pr"]}
    observations = [dict(subject, identity=f"author-{author}", producer="github-pr",
                         obligation="author", outcome=str(author) if owner else "external", collection="complete",
                         tick=tick, attempt=1)]
    if not owner:
        trusted["review"] = [LOGIN]
        rows = snapshot["reviews"]
        for row in rows:
            require(re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", row["submitted_at"]),
                    "ambiguous review time")
        if rows:
            latest = max(rows, key=lambda r: r["submitted_at"])
            require(sum(r["submitted_at"] == latest["submitted_at"] for r in rows) == 1,
                    "tied latest reviews")
            outcomes = {"APPROVED": "approved", "CHANGES_REQUESTED": "changes_requested"}
            observations.append(dict(subject, identity=f"review-{latest['id']}", producer=LOGIN,
                                     obligation="review", outcome=outcomes.get(latest["state"], "unknown"),
                                     collection="complete", tick=tick, attempt=1))
    route = "owner" if owner else "external"
    return {
        "schema": "axio.merge.input/1",
        "subject": dict(subject, id=f"{REPO}#{subject['pull_request']}"),
        "context": dict(evaluation_tick=tick, window_start_tick=tick - 1,
                        window_end_tick=tick, trusted_producers=trusted, trusted_grant_issuers=[]),
        "policy": dict(id=f"git-warp-{route}-v1", semantics="axio.merge.eval/1",
                       required=required, nonwaivable=required, exception_allowed=False,
                       dependencies={}, obligation_specs={
                           "author": dict(positive_outcomes=[str(OWNER) if owner else "external"],
                                          adverse_outcomes=[])}),
        "observations": observations,
        "grant": None,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pr", type=int)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    require(args.pr > 0, "invalid PR")
    snap = capture(args.pr)
    require(snap == capture(args.pr), "unstable review snapshot")
    args.out.mkdir(mode=0o700)
    for name, data in [("snapshot", snap), ("bundle", bundle(snap, int(time.time())))]:
        (args.out / f"{name}.json").write_text(json.dumps(data, indent=2) + "\n")
    result = subprocess.run(["axio", "evaluate", "--bundle", "bundle.json",
                             "--out", "receipt.json"], cwd=args.out, timeout=60)
    require(result.returncode in (0, 1), "evaluation error")
    subprocess.run(["axio", "verify", "--bundle", "bundle.json", "--receipt", "receipt.json"],
                   cwd=args.out, check=True, timeout=60)
    require(snap == capture(args.pr), "stale capture, discard this sample")
    print("Shadow only. Verified evaluation exit", result.returncode, "No merge authority.")


if __name__ == "__main__":
    main()
