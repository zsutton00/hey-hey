"""Run from apps/cli with python3 scripts/test-renderer-terminal.py."""
import os
import pty
import select
import signal
import subprocess
import tempfile
import termios
import time


def read_until(fd, marker):
    output = bytearray()
    deadline = time.monotonic() + 25
    while marker not in output:
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
            raise AssertionError(f"Missing {marker!r}: {output[-1000:]!r}")
        output.extend(os.read(fd, 65536))
    return output


with tempfile.TemporaryDirectory() as home:
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (30, 100))
    original = termios.tcgetattr(slave)
    bridge = subprocess.Popen(
        ["node", "--import", "tsx", "src/index.tsx"],
        stdin=slave, stdout=slave, stderr=slave, start_new_session=True,
        env=dict(os.environ, HOME=home, CI="false", TERM="xterm-256color"),
    )
    try:
        read_until(master, b"\x1b[?2026l")
        deadline = time.monotonic() + 5
        while termios.tcgetattr(slave) == original and time.monotonic() < deadline:
            time.sleep(0.02)
        assert termios.tcgetattr(slave) != original, "renderer never entered raw mode"
        children = subprocess.check_output(
            ["ps", "-ax", "-o", "pid=,ppid=,command="], text=True
        ).splitlines()
        renderer, = [int(pid) for pid, parent, command in
                     (line.split(None, 2) for line in children)
                     if int(parent) == bridge.pid and "--terminal-renderer" in command]
        os.kill(renderer, signal.SIGKILL)
        recovery = read_until(master, b"renderer exited (SIGKILL)")
        restored = termios.tcgetattr(slave)
        # BSD sets PENDIN when re-entering canonical mode until the next read.
        pending_input = getattr(termios, "PENDIN", 0)
        restored[3] &= ~pending_input
        original[3] &= ~pending_input
        assert restored == original
        assert b"\x1b[?25h" in recovery.split(b"The Hey Hey terminal view")[0]
    finally:
        os.killpg(bridge.pid, signal.SIGKILL)
        bridge.wait()
        os.close(slave)
        os.close(master)
