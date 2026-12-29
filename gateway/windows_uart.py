"""Windows UART bridge. Only encrypted frames and public handshakes cross stdio."""
import sys
import time
import serial

with serial.Serial(port=None, baudrate=int(sys.argv[2]), timeout=0.5) as port:
    port.dtr = False
    port.rts = False
    port.port = sys.argv[1]
    port.open()
    time.sleep(0.4)
    port.reset_input_buffer()
    port.write(b"\n")
    for frame in sys.stdin.buffer:
        if frame.startswith(b"P1 "):
            # Wait for the user to open the local menu, then stop polling.
            until = time.monotonic() + 300
            while time.monotonic() < until:
                port.write(frame)
                reply = port.read_until(b"\n", 128)
                if reply.startswith(b"P2 ") and reply.endswith(b"\n"):
                    sys.stdout.buffer.write(reply)
                    sys.stdout.buffer.flush()
                    break
            else:
                sys.exit(1)
            continue
        port.write(frame)
        if frame.startswith(b"H2 "):
            continue
        expected = b"P4 " if frame.startswith(b"P3 ") else b"D1 " if frame.startswith(b"H1 ") else b"E1 "
        deadline = time.monotonic() + (5 if expected == b"D1 " else 635)
        pending = bytearray()
        while time.monotonic() < deadline:
            pending.extend(port.read(port.in_waiting or 1))
            if len(pending) > 8192:
                sys.exit(1)
            if b"\n" not in pending:
                continue
            line, _, pending = pending.partition(b"\n")
            response = line + b"\n"
            if response.startswith(expected) and response.endswith(b"\n"):
                sys.stdout.buffer.write(response)
                sys.stdout.buffer.flush()
                break
        else:
            sys.exit(1)
