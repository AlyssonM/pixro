import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {EventEmitter} from 'node:events';

export class WindowsUart extends EventEmitter {
  constructor(port, baudRate) {
    super();
    this.port = port;
    this.baudRate = baudRate;
  }
  open(done) {
    const python = join(homedir(), '.platformio', 'penv', 'Scripts', 'python.exe');
    const script = fileURLToPath(new URL('./windows_uart.py', import.meta.url));
    const args = [script, this.port, String(this.baudRate)];
    const env = {...process.env};
    delete env.WALLET_SERIAL_PSK_HEX;
    const proc = existsSync(python)
      ? spawn(python, args, {windowsHide:true, env})
      : spawn('uv', ['run','--with','pyserial==3.5','python', ...args], {windowsHide:true, env});
    this.proc = proc;
    proc.once('spawn', () => { this.isOpen = true; done(); });
    proc.once('error', done);
    proc.stdin.on('error', e => this.emit('error',e));
    proc.stdout.on('data', data => this.emit('data', data));
    proc.stderr.resume();
    proc.once('close', () => { this.isOpen = false; this.emit('close'); });
  }
  write(line, done) { this.proc.stdin.write(line, done); }
  close(done) {
    this.proc.once('close',done);
    this.proc.stdin.end();
    if (!this.proc.killed) this.proc.kill();
  }
}
