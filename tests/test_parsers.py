"""Sanitized offline unit tests for agent detection and picking the reply to copy.

Run with:
  python3 -m unittest discover -s tests -v
"""

import json
import os
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "mods", "space-tree"))

import live  # noqa: E402
import reply  # noqa: E402


def write_jsonl(records):
    f = tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False, encoding="utf-8")
    for rec in records:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    f.close()
    return f.name


class AgentDetectionTests(unittest.TestCase):
    def test_claude_with_version_as_process_name(self):
        fg = {"name": "2.1.347", "argv": ["/usr/local/bin/claude", "--resume"]}
        self.assertEqual(live.agent_of(fg), "claude")
        self.assertIsNone(live.agent_of({"name": "2.1.347", "argv": ["other", "claude"]}))

    def test_claude_by_process_name_without_argv(self):
        self.assertEqual(live.agent_of({"name": "claude"}), "claude")


class CodexSessionTests(unittest.TestCase):
    def test_newest_file_of_a_subagent_is_passed_over(self):
        def session(source):
            return write_jsonl([{"type": "session_meta", "payload": {"id": "x", "cwd": "/w", "source": source}}])
        main, sub = session("cli"), session({"subagent": {"thread_spawn": {}}})
        self.addCleanup(os.unlink, main)
        self.addCleanup(os.unlink, sub)
        os.utime(main, (1000, 1000))
        os.utime(sub, (2000, 2000))
        with mock.patch.object(live.glob, "glob", return_value=[main, sub]), mock.patch.object(live, "started", return_value=500):
            self.assertEqual(live.codex_session({"pid": 1, "cwd": "/w"}), main)
            self.assertIsNone(live.codex_session({"pid": 1, "cwd": "/other"}))


class ReplyTests(unittest.TestCase):
    def tearDown(self):
        for p in getattr(self, "_files", []):
            try:
                os.unlink(p)
            except OSError:
                pass

    def make_jsonl(self, records):
        path = write_jsonl(records)
        self._files = getattr(self, "_files", []) + [path]
        return path

    def test_agy_replies_split_at_messages(self):
        path = self.make_jsonl([
            {"type": "USER_INPUT", "content": "<USER_REQUEST>\nInvestigate the crash\n</USER_REQUEST>"},
            {"type": "PLANNER_RESPONSE", "tool_calls": [{"name": "read_file", "args": {"Path": "/tmp/a.py"}}]},
            {"type": "GENERIC", "content": "file contents"},
            {"type": "PLANNER_RESPONSE", "content": "Working on it, please wait."},
            {"type": "SYSTEM_MESSAGE", "content": "background task done"},
            {"type": "PLANNER_RESPONSE", "content": "Root cause found and fixed."},
        ])
        runs = reply.all_runs(reply.agy_blocks(path))
        self.assertEqual(runs, ["Working on it, please wait.", "Root cause found and fixed."])

    def test_reply_pick_visible_prefers_lowest_on_screen(self):
        runs = [
            "First answer explaining the architecture in detail for the reader.",
            "Second answer listing the exact commands to verify the rollout.",
            "Third answer that is scrolled below the current viewport window.",
        ]
        screen = (
            "First answer explaining the architecture in detail for the reader.\n"
            "Second answer listing the exact commands to verify the rollout.\n"
        )
        self.assertEqual(reply.pick_visible(runs, screen), 1)
        self.assertIsNone(reply.pick_visible(runs, "unrelated compiler output only"))


if __name__ == "__main__":
    unittest.main()
