import json
import os
import subprocess
import sys
import time
import termios
import tty

graphics_module = sys.argv[1]
master, slave = os.openpty()
child = subprocess.Popen(
    ["node", "-e", f"require({json.dumps(graphics_module)}).probeGraphics(null).then((r) => console.log(r))"],
    stdin=slave,
    stdout=slave,
    stderr=slave,
)

output = b""
while b"\x1b[c" not in output:
    output += os.read(master, 4096)
os.write(master, b"\x1b_Gi=4207;OK\x1b\\")
time.sleep(0.1)
os.write(master, b"\x1b[?62;22c")

child.wait(timeout=10)
time.sleep(0.05)
while True:
    try:
        os.set_blocking(master, False)
        chunk = os.read(master, 4096)
        if not chunk:
            break
        output += chunk
    except (BlockingIOError, OSError):
        break

tty.setraw(slave, termios.TCSANOW)
os.set_blocking(slave, False)
try:
    leftover = os.read(slave, 4096)
except BlockingIOError:
    leftover = b""

print(json.dumps({"output": output.decode("latin-1"), "leftover": leftover.decode("latin-1")}))
