import fcntl
import os
import select
import struct
import sys
import termios

master, slave = os.openpty()
fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
# On macOS a terminal stops working when the process that owns it exits, so own it here like a shell would.
os.setsid()
fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
sys.stdout.write(os.ttyname(slave) + "\n")
sys.stdout.flush()
out = sys.stdout.buffer
while True:
    ready, _, _ = select.select([master, 0], [], [])
    if master in ready:
        try:
            data = os.read(master, 65536)
        except OSError:
            break
        if not data:
            break
        out.write(data)
        out.flush()
    if 0 in ready:
        data = os.read(0, 65536)
        if not data:
            break
        os.write(master, data)
