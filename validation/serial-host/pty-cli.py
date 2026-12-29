"""Linux PTY integration test. Uses a fake device response and no real wallet."""
import os
import pty
import select
import subprocess
import threading
import time
import tty

root = os.path.abspath(os.path.join(os.path.dirname(__file__), "../.."))
harness = os.environ["SERIAL_HARNESS"]
master, slave = pty.openpty()
tty.setraw(slave)
env = dict(os.environ, WALLET_SERIAL_PORT=os.ttyname(slave), WALLET_SERIAL_PSK_HEX="ab"*32)
device = subprocess.Popen([harness, "--cli"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
stop = threading.Event()

def bridge():
    while not stop.is_set():
        ready, _, _ = select.select([master, device.stdout], [], [], 0.1)
        for source in ready:
            data = os.read(source if isinstance(source, int) else source.fileno(), 8192)
            if not data:
                return
            if source == master:
                device.stdin.write(data)
                device.stdin.flush()
            else:
                os.write(master, data)

thread = threading.Thread(target=bridge, daemon=True)
thread.start()

def owner(command, prompts):
    m, s = pty.openpty()
    args = ["node"]
    if command.startswith("generate-wallet"):
        args += ["--import", "./validation/serial-host/mock-curby.mjs"]
    child = subprocess.Popen([*args, "gateway/owner.mjs", *command.split()], cwd=root, env=env,
                             stdin=s, stdout=s, stderr=s, close_fds=True)
    os.close(s)
    received = b""
    try:
        for prompt, value in prompts:
            deadline = time.monotonic() + 10
            while prompt not in received:
                if time.monotonic() > deadline:
                    raise RuntimeError("Owner prompt timed out")
                ready, _, _ = select.select([m], [], [], 0.1)
                if ready:
                    received += os.read(m, 4096)
            received = received.split(prompt, 1)[1]
            time.sleep(0.05)
            os.write(m, value + b"\n")
        child.wait(timeout=10)
        if child.returncode != 0:
            raise RuntimeError("Owner command failed: " + command)
    finally:
        if child.poll() is None:
            child.kill()
        os.close(m)

try:
    result = subprocess.run(["node", "gateway/cli.mjs", "status"], cwd=root, env=env,
                            text=True, capture_output=True, timeout=10, check=True)
    assert "0x1111111111111111111111111111111111111111" in result.stdout
    owner("provision", [(b"12 or 24 English words", b"abandon "*11+b"about"),
                        (b"BIP39 passphrase", "é漢字".encode()),
                        (b"Repeat passphrase", "é漢字".encode())])
    for count in (12, 24):
        owner(f"generate-wallet {count}", [(b"BIP39 passphrase", b"test-only"),
                                         (b"Repeat passphrase", b"test-only")])
    owner("set_time", [(b"Type SET_TIME to continue", b"SET_TIME")])
    owner("arm", [(b"Type ARM to continue", b"ARM")])
    owner("disarm", [(b"Type DISARM to continue", b"DISARM")])
    print("PTY gateway status and interactive owner commands passed")
finally:
    stop.set()
    device.terminate()
    thread.join(timeout=1)
    os.close(master)
    os.close(slave)
