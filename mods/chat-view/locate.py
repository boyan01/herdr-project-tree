"""Where a terminal's agent keeps its session, and what "/" offers it.

Usage: python3 -I locate.py <terminal>            -> {agent, path} (path null: no session yet)
       python3 -I locate.py --commands <agent> <cwd> -> [{name, description}]
"""

import glob
import json
import os
import re
import sys

sys.path.insert(0, os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "space-tree")))
from live import foreground, session  # noqa: E402

BUILTIN = {
    "claude": {
        "compact": "Clear the conversation but keep a summary in context",
        "clear": "Clear the conversation and free up context",
        "context": "Show how the context is used",
        "cost": "Show the cost and duration of this session",
        "model": "Switch to another model",
        "init": "Write a CLAUDE.md with notes on the codebase",
        "review": "Review a pull request",
    },
    "codex": {
        "model": "Choose what model and reasoning effort to use",
        "permissions": "Choose what Codex is allowed to do",
        "review": "Review any changes and find issues",
        "new": "Start a new chat during a conversation",
        "compact": "Summarize the conversation to free up context",
        "status": "Show session configuration and token usage",
    },
    "pi": {
        "model": "Select model",
        "thinking": "Set thinking level",
        "new": "Start a new session",
        "compact": "Manually compact the session context",
        "tree": "Navigate the session tree",
    },
    "agy": {
        "model": "Set a model",
        "clear": "Clear conversation and start a new one",
        "context": "Visualize current context usage",
        "effort": "Set the reasoning effort",
    },
}


def described(path):
    """The `description:` of a Markdown file's front matter."""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            head = f.read(4096)
    except OSError:
        return ""
    m = re.match(r"---\n(.*?)\n---", head, re.S)
    d = m and re.search(r"^description:[ \t]*(.+)$", m.group(1), re.M)
    return d.group(1).strip().strip("\"'")[:160] if d else ""


def commands(agent, cwd):
    out = dict(BUILTIN.get(agent, {}))
    if agent == "claude":
        for root in (os.path.expanduser("~/.claude"), os.path.join(cwd, ".claude")):
            for p in sorted(glob.glob(os.path.join(root, "skills", "*", "SKILL.md"))):
                out.setdefault(os.path.basename(os.path.dirname(p)), described(p))
            for p in sorted(glob.glob(os.path.join(root, "commands", "*.md"))):
                out.setdefault(os.path.basename(p)[:-3], described(p))
    return [{"name": k, "description": v} for k, v in out.items()]


if __name__ == "__main__":
    if sys.argv[1] == "--commands":
        result = commands(sys.argv[2], sys.argv[3])
    else:
        agent, path = session(foreground(sys.argv[1]))
        result = {"agent": agent, "path": path if path and os.path.isfile(path) else None}
    print(json.dumps(result, ensure_ascii=False))
