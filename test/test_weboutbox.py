#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 MOD Audio UG
# SPDX-License-Identifier: AGPL-3.0-or-later

"""mod.weboutbox: what reaches the web UI while a "data_ready" answer is pending.

Run with:  python3 -m unittest discover -s test -p 'test_*.py'
"""

import os
import sys
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from mod.weboutbox import WebOutbox, WebPage, PAGE_TIMEOUT, PING_INTERVAL, DATA_READY_REASK


class Socket(object):
    """A page's websocket, with what it was sent."""
    def __init__(self, fail=False):
        self.sent = []
        self.fail = fail

    def write_message(self, msg):
        if self.fail:
            raise IOError("closed")
        self.sent.append(msg)


def outbox():
    out = []
    return WebOutbox(out.append), out


class TestWebOutbox(unittest.TestCase):

    def test_merge_per_key(self):
        box, out = outbox()
        for msg in ("param_set a x 1", "param_set b x 5", "param_set a x 2",
                    "output_set a y 0.5", "output_set a y 0.7",
                    "patch_set a 1 urn:p s hello world", "patch_set a 0 urn:p s other",
                    "patch_set a 1 urn:q s more", "patch_set b 1 urn:p s more", "patch_set a 1 urn:p s bye",
                    "transport 1 4 120 none", "transport 0 4 90 none",
                    "stats 10.0 0", "stats 12.5 1", "sys_stats 1 2 3", "sys_stats 4 5 6"):
            box.send(msg, True)
        assert out == []
        box.flush()
        # newest value per key, in the place of the key's first message;
        # patch_set per (instance, uri), whatever the writable flag
        assert out == ["param_set a x 2", "param_set b x 5", "output_set a y 0.7",
                       "patch_set a 1 urn:p s bye", "patch_set a 1 urn:q s more", "patch_set b 1 urn:p s more",
                       "transport 0 4 90 none", "stats 12.5 1", "sys_stats 4 5 6"], out

    def test_ordered_flushes_everything_held_before_it(self):
        box, out = outbox()
        for msg in ("param_set a x 1", "param_set a x 2", "add X", "param_set a x 3",
                    "connect p q", "connect p q", "remove X"):
            box.send(msg, True)
        # ordered messages are never merged or held, and nothing held crosses one
        assert out == ["param_set a x 2", "add X", "param_set a x 3",
                       "connect p q", "connect p q", "remove X"], out
        box.flush()
        assert len(out) == 6

    def test_control_written_at_once_and_flushes_nothing(self):
        box, out = outbox()
        box.send("param_set a x 1", True)
        for msg in ("data_ready 5", "ping", "stop"):
            box.send(msg, True)
        assert out == ["data_ready 5", "ping", "stop"]
        box.flush()
        assert out[-1] == "param_set a x 1"

    def test_logs_capped_to_newest(self):
        box, out = outbox()
        for i in range(150):
            box.send("log 1 line %d" % i, True)
        box.send("param_set a x 1", True)
        box.flush()
        assert out == ["log 1 line %d" % i for i in range(50, 150)] + ["param_set a x 1"], out
        # log lines and values keep the order they came in
        del out[:]
        for msg in ("param_set a x 2", "log 1 after", "param_set a x 3", "param_set b x 1"):
            box.send(msg, True)
        box.flush()
        assert out == ["param_set a x 3", "log 1 after", "param_set b x 1"], out
        # not held: written through, in order
        box.send("log 1 now", False)
        assert out[-1] == "log 1 now"

    def test_peaks_merged_by_maximum(self):
        box, out = outbox()
        for msg in ("pmdb /graph/p -20.000000", "pmdb /graph/p -30.000000", "pmdb /graph/q -50.000000",
                    "plugin_cpu_load a 5.000000", "plugin_cpu_load a 3.000000",
                    "cpu_load a 4.000000", "cpu_load a 2.000000"):
            box.send(msg, True)
        box.flush()
        # cpu_load is Starless' name for plugin_cpu_load
        assert out == ["pmdb /graph/p -20.000000", "pmdb /graph/q -50.000000",
                       "plugin_cpu_load a 5.000000", "cpu_load a 4.000000"], out
        del out[:]
        for msg in ("pmdb /graph/p -20.000000", "pmdb /graph/p -10.000000",
                    "plugin_cpu_load a 5.000000", "plugin_cpu_load a 7.000000"):
            box.send(msg, True)
        box.flush()
        assert out == ["pmdb /graph/p -10.000000", "plugin_cpu_load a 7.000000"], out

    def test_not_holding_writes_everything_through(self):
        box, out = outbox()
        msgs = ["param_set a x 1", "param_set a x 2", "pmdb p -30", "pmdb p -20", "log 1 hi", "add X"]
        for msg in msgs:
            box.send(msg, False)
        assert out == msgs

    def test_flush_on_answer(self):
        box, out = outbox()
        box.send("param_set a x 1", True)
        box.send("log 1 hi", True)
        box.flush()                     # Session.ws_data_ready, before holding stops
        assert out == ["param_set a x 1", "log 1 hi"]
        box.flush()
        assert len(out) == 2            # written once only
        box.send("param_set a x 2", False)
        assert out[-1] == "param_set a x 2"

    def test_memory_bounded_while_holding(self):
        box, out = outbox()
        for i in range(20000):
            box.send("output_set p%d meter %f" % (i % 50, i), True)
            box.send("pmdb /graph/p%d %f" % (i % 4, -i), True)
            box.send("log 1 line %d" % i, True)
        assert out == []
        assert len(box.held) == 54 + 100 and len(box.logs) == 100

    def test_empty_flush_writes_nothing(self):
        box, out = outbox()
        box.flush()
        box.send("add X", True)
        assert out == ["add X"]


class TestWebPage(unittest.TestCase):

    def test_asked_once_until_answered(self):
        ws = Socket()
        page = WebPage(ws, 0.0)
        page.send("param_set a x 1")
        assert ws.sent == ["param_set a x 1"]
        page.ask(1, 0.0)
        page.ask(2, 0.1)                 # still waiting for 1: not asked again
        page.send("param_set a x 2")
        page.send("param_set a x 3")
        assert ws.sent == ["param_set a x 1", "data_ready 1"]
        assert not page.answered(2)
        assert page.answered(1)
        assert ws.sent[-1] == "param_set a x 3"
        page.ask(3, 0.2)
        assert ws.sent[-1] == "data_ready 3"

    def test_hidden_holds_until_shown(self):
        ws = Socket()
        page = WebPage(ws, 0.0)
        page.set_hidden(True, 0.0)
        page.ask(1, 0.0)                 # a hidden page is not asked
        for i in range(1000):
            page.send("output_set a meter %d" % i)
        page.send("add X")               # order kept: nothing held crosses it
        page.send("param_set a x 9")
        assert ws.sent == ["output_set a meter 999", "add X"]
        page.set_hidden(False, 1.0)
        assert ws.sent[-1] == "param_set a x 9"
        page.ask(2, 1.0)
        assert ws.sent[-1] == "data_ready 2"

    def test_hidden_while_asked(self):
        ws = Socket()
        page = WebPage(ws, 0.0)
        page.ask(1, 0.0)
        page.set_hidden(True, 0.1)
        page.send("param_set a x 1")
        # a late answer from the hidden page writes nothing to it
        assert page.answered(1)
        assert ws.sent == ["data_ready 1"]
        # shown again: what it missed
        page.set_hidden(False, 0.2)
        assert ws.sent[-1] == "param_set a x 1"

    def test_shown_while_asked_asks_again(self):
        ws = Socket()
        page = WebPage(ws, 0.0)
        page.ask(1, 0.0)
        page.set_hidden(True, 0.1)
        page.set_hidden(False, 5.0)
        assert ws.sent == ["data_ready 1", "data_ready 1"]

    def test_tick_reasks_pings_and_gives_up(self):
        ws = Socket()
        page = WebPage(ws, 0.0)
        page.ask(1, 0.0)
        assert page.tick(DATA_READY_REASK - 0.1)
        assert ws.sent == ["data_ready 1"]
        assert page.tick(DATA_READY_REASK)
        assert ws.sent == ["data_ready 1", "data_ready 1"]
        assert page.tick(PING_INTERVAL)
        assert "ping" in ws.sent
        page.heard = PING_INTERVAL      # it answered
        assert page.tick(PING_INTERVAL + PAGE_TIMEOUT - 1)
        assert not page.tick(PING_INTERVAL + PAGE_TIMEOUT)

    def test_idle_page_is_not_closed(self):
        # nothing held for it, a client that never answers "ping" stays open
        page = WebPage(Socket(), 0.0)
        assert page.tick(PAGE_TIMEOUT * 10)

    def test_failing_socket_only_affects_its_page(self):
        bad, good = Socket(fail=True), Socket()
        pages = [WebPage(bad, 0.0), WebPage(good, 0.0)]
        for page in pages:
            page.ask(1, 0.0)
            page.send("param_set a x 1")
        for page in pages:
            page.answered(1)
            page.send("add X")
        assert good.sent == ["data_ready 1", "param_set a x 1", "add X"]


if __name__ == "__main__":
    unittest.main()
