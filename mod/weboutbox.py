# SPDX-FileCopyrightText: 2026 MOD Audio UG
# SPDX-License-Identifier: AGPL-3.0-or-later

"""What mod-ui writes to each web UI page while that page is not reading.

mod-host is re-armed whether or not the pages answer "data_ready", so a hidden or
suspended tab would otherwise get every batch, and a tab that stops reading would make
Tornado buffer them without limit. Each page has its own outbox. While the page's answer
is pending, or the page says it is hidden, value messages are held, only the newest per
key, and written all at once when the page answers or shows again. Every other message
keeps its order: whatever is held is written first, so held values never cross it.

Not in session.py because that module builds the Session (HMI port, Host) when it is
imported, and this can be tested on its own (test/test_weboutbox.py).
"""

import logging

from collections import deque, OrderedDict

# Kinds a newer message replaces while held, with how many leading words make the key:
# param_set/output_set INSTANCE SYMBOL VALUE, patch_set INSTANCE WRITABLE URI TYPE VALUE
# (keyed without WRITABLE, see _key), pmdb PORT DB, plugin_cpu_load INSTANCE LOAD;
# the others carry their whole state. cpu_load is the name Starless gives plugin_cpu_load.
MERGED = {
    "param_set": 3,
    "output_set": 3,
    "patch_set": 4,
    "pmdb": 2,
    "plugin_cpu_load": 2,
    "cpu_load": 2,
    "transport": 1,
    "stats": 1,
    "sys_stats": 1,
}
# Merged by keeping the highest value, the peak since the page last saw one.
PEAK = ("pmdb", "plugin_cpu_load", "cpu_load")
# Written at once, with nothing held flushed before them.
CONTROL = ("data_ready", "ping", "stop")
# Plugin log lines kept while held, the newest ones.
MAX_LOGS = 100

# Re-ask a page for its "data_ready" answer after this long: an answer can get lost, and
# each ask restarts the page's reply timer, so not more often.
DATA_READY_REASK = 2.0
# A page is pinged this often, and closed when it has said nothing for PAGE_TIMEOUT while
# something is held for it: a frozen tab or a dead connection would otherwise make Tornado
# buffer for it for good. A page that is only idle, with nothing asked, is left alone, so a
# client that does not answer "ping" is not closed for that alone.
PING_INTERVAL = 10.0
PAGE_TIMEOUT = 60.0


def _key(msg, words):
    key = msg.split(" ", words)[:words]
    if key[0] == "patch_set":
        # one parameter per instance and uri, the writable flag aside
        key = key[:2] + key[3:]
    return tuple(key)


def _value(msg):
    return float(msg.rsplit(" ", 1)[1])


class WebOutbox(object):
    def __init__(self, write):
        self.write = write
        # values and log lines, in the order they came; 3.4 dicts have no order
        self.held = OrderedDict()
        self.logs = deque()
        self.log_count = 0

    def send(self, msg, holding):
        cmd = msg.split(" ", 1)[0]
        if cmd in CONTROL:
            self.write(msg)
            return
        if holding and cmd == "log":
            self.log_count += 1
            key = ("log", self.log_count)
            self.held[key] = msg
            self.logs.append(key)
            if len(self.logs) > MAX_LOGS:
                del self.held[self.logs.popleft()]
            return
        words = MERGED.get(cmd)
        if not holding or words is None:
            self.flush()
            self.write(msg)
            return
        key = _key(msg, words)
        old = self.held.get(key)
        if cmd in PEAK and old is not None and _value(old) >= _value(msg):
            return
        # a key already held keeps its place
        self.held[key] = msg

    def flush(self):
        if not self.held:
            return
        msgs = list(self.held.values())
        self.clear()
        for msg in msgs:
            self.write(msg)

    def clear(self):
        self.held.clear()
        self.logs.clear()


class WebPage(object):
    """One open page: its socket, what is held for it, and where it is in the "data_ready" exchange."""

    def __init__(self, ws, now):
        self.ws = ws
        self.outbox = WebOutbox(self.write)
        # the page said it is hidden (document.visibilityState), it reads nothing until shown
        self.hidden = False
        # the "data_ready" counter the page was asked and has not answered yet
        self.counter = None
        self.asked = 0.0
        # when the page last said anything, and when it was last pinged
        self.heard = now
        self.pinged = now

    @property
    def holding(self):
        return self.hidden or self.counter is not None

    def send(self, msg):
        self.outbox.send(msg, self.holding)

    def write(self, msg):
        # a socket that is closing must not stop the other pages from getting the message
        try:
            self.ws.write_message(msg)
        except Exception as e:
            logging.warning("[session] websocket write failed: %s", e)

    def ask(self, counter, now):
        """Ask for an answer to this mod-host batch, unless one is still pending or the page is hidden."""
        if self.hidden or self.counter is not None:
            return
        self.counter = counter
        self.asked = now
        self.write("data_ready %i" % counter)

    def answered(self, counter):
        """The page answered "data_ready". True when it was the one it was asked."""
        if counter != self.counter:
            return False
        self.counter = None
        if not self.hidden:
            self.outbox.flush()
        return True

    def set_hidden(self, hidden, now):
        self.hidden = hidden
        if hidden:
            return
        if self.counter is None:
            # what changed while hidden, newest per key: the page is up to date again
            self.outbox.flush()
        else:
            # asked before it hid: its answer brings it up to date
            self.asked = now
            self.write("data_ready %i" % self.counter)

    def tick(self, now):
        """Called every second. False when the page has gone quiet for too long and must be closed."""
        if self.holding and now - self.heard >= PAGE_TIMEOUT:
            return False
        if now - self.pinged >= PING_INTERVAL:
            self.pinged = now
            self.write("ping")
        if self.counter is not None and not self.hidden and now - self.asked >= DATA_READY_REASK:
            self.asked = now
            self.write("data_ready %i" % self.counter)
        return True
