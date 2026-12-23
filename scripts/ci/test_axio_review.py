"""Offline fixture tests. Run python3 scripts/ci/test_axio_review.py."""
import unittest
from unittest.mock import patch

import axio_review as pilot


class PilotTest(unittest.TestCase):
    def setUp(self):
        self.pr = dict(number=7, state="open", mergeable=True, user=dict(id=42),
                       base=dict(ref="main", sha="a"*40, repo=dict(full_name=pilot.REPO)),
                       head=dict(sha="b"*40), merge_commit_sha="c"*40)
        self.row = dict(id=1, state="APPROVED", commit_id="b"*40,
                        user=dict(id=pilot.BOT, login=pilot.LOGIN, type="Bot"),
                        submitted_at="2026-12-21T01:00:00Z")

    def project(self, *pages):
        with patch.object(pilot, "api", side_effect=[self.pr, *pages]):
            return pilot.bundle(pilot.capture(7), 123)

    def test_owner_only(self):
        self.pr["user"]["id"] = pilot.OWNER
        self.assertEqual(self.project([])["policy"]["required"], ["author"])
        self.pr["user"]["id"] = 42
        self.assertEqual(self.project([])["policy"]["required"], ["author", "review"])

    def test_stale_or_human(self):
        rows = [dict(self.row, commit_id="d"*40),
                dict(self.row, id=2, user=dict(login="human", id=123))]
        self.assertEqual(len(self.project(rows)["observations"]), 1)

    def test_latest(self):
        for state, expected in [("COMMENTED", "unknown"), ("DISMISSED", "unknown"),
                                ("CHANGES_REQUESTED", "changes_requested"), ("APPROVED", "approved")]:
            newer = dict(self.row, id=2, submitted_at="2026-12-21T02:00:00Z", state=state)
            self.assertEqual(self.project([newer, self.row])["observations"][-1]["outcome"], expected)

    def test_refuse_ambiguity(self):
        for rows in [[self.row, self.row], [self.row, dict(self.row, id=2)],
                     [dict(self.row, user=dict(self.row["user"], id=777))]]:
            with self.assertRaises(ValueError):
                self.project(rows)

    def test_pagination(self):
        first = [dict(self.row, id=i+10, user=dict(login="user", id=444)) for i in range(100)]
        self.assertEqual(self.project(first, [self.row])["observations"][-1]["outcome"], "approved")
        with self.assertRaises(RuntimeError):
            self.project(first, RuntimeError("API unavailable"))


if __name__ == "__main__":
    unittest.main()
