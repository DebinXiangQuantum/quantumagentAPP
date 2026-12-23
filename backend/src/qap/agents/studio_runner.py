"""Fail-closed Linux execution for the QCL studio."""

import asyncio
import base64
import codecs
import binascii
import json
import math
import os
from pathlib import Path
import shutil
import signal
import stat
import struct
import subprocess
import sys
import time
from typing import Callable
import zlib


_IMAGE_BYTES = 2 * 1024**2
_IMAGE_COUNT = 8
_IMAGE_WIRE_BYTES = 24 * 1024**2
_MAX_SOURCE_BYTES = 1024**2
# Only public dynamic libraries are shared. Never bind host /, /home, /etc or /usr.
_SYSTEM_LIBS = ("/usr/lib/x86_64-linux-gnu", "/lib/x86_64-linux-gnu", "/lib64")

# This trusted bootstrap is delivered as an argv value; source arrives over stdin.
# Files exist only in namespace-owned tmpfs. The separate artifact pipe is untrusted
# and is bounded and validated again in the parent process.
_BOOTSTRAP = r'''
import base64, importlib.machinery, json, math, os, resource, stat, sys, traceback, types
image_fd = int(sys.argv[1])
os.set_inheritable(image_fd, False)
cpu = max(1, math.ceil(float(sys.argv[2])))
for key, value in [(resource.RLIMIT_AS, int(sys.argv[3])*1024**2), (resource.RLIMIT_NPROC, 128),
                   (resource.RLIMIT_NOFILE, 128), (resource.RLIMIT_FSIZE, 16*1024**2),
                   (resource.RLIMIT_CPU, cpu), (resource.RLIMIT_CORE, 0)]:
    resource.setrlimit(key, (value, value))

class PlotLoader:
    """Wrap pyplot only when imported; ordinary programs need no plot startup."""
    def __init__(self, loader):
        self.loader = loader
    def create_module(self, spec):
        return self.loader.create_module(spec)
    def exec_module(self, module):
        self.loader.exec_module(module)
        def show(*args, **kwargs):
            for number in module.get_fignums()[:8]:
                module.figure(number).savefig('/work/studio-figure-%s.png' % number)
        module.show = show

class PlotFinder:
    """Intercept pyplot's standard loader without rewriting user source."""
    def find_spec(self, fullname, path=None, target=None):
        if fullname == 'matplotlib.pyplot':
            spec = importlib.machinery.PathFinder.find_spec(fullname, path)
            if spec and spec.loader:
                spec.loader = PlotLoader(spec.loader)
            return spec

sys.meta_path.insert(0, PlotFinder())
source = sys.stdin.buffer.read(1024**2 + 1)
if len(source) > 1024**2:
    raise ValueError('source limit exceeded')
with open('/work/program.py', 'xb') as program:
    program.write(source)
main = types.ModuleType('__main__')
main.__file__, main.__package__ = '/work/program.py', None
sys.modules['__main__'] = main
failed = False
try:
    sys.argv = ['/work/program.py']
    exec(compile(source, '/work/program.py', 'exec'), main.__dict__)
except SystemExit as exc:
    failed = bool(exc.code)
    if failed and not isinstance(exc.code, int):
        print(exc.code, file=sys.stderr)
except BaseException:
    failed = True
    traceback.print_exc()
finally:
    images = []
    # dirfd plus O_NOFOLLOW/O_NONBLOCK prevents swapped symlinks and FIFO hangs.
    directory = os.open('/work', os.O_RDONLY | os.O_DIRECTORY)
    try:
        with os.scandir(directory) as entries:
            for index, entry in enumerate(entries):
                if index >= 128 or len(images) >= 8:
                    break
                if not entry.name.endswith('.png') or not entry.is_file(follow_symlinks=False):
                    continue
                fd = None
                try:
                    fd = os.open(entry.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
                    info = os.fstat(fd)
                    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 2*1024**2:
                        continue
                    with os.fdopen(fd, 'rb') as stream:
                        fd = None
                        data = stream.read(2*1024**2 + 1)
                    if len(data) <= 2*1024**2:
                        images.append({'name': entry.name, 'data': base64.b64encode(data).decode('ascii')})
                except OSError:
                    pass
                finally:
                    if fd is not None:
                        os.close(fd)
    finally:
        os.close(directory)
    with os.fdopen(image_fd, 'wb') as stream:
        stream.write(json.dumps(images).encode('utf-8'))
raise SystemExit(1 if failed else 0)
'''


def _valid_png(data: bytes) -> bool:
    """Validate bounded, noninterlaced 8-bit PNG chunks and pixel decompression."""
    if not 0 < len(data) <= _IMAGE_BYTES or not data.startswith(b"\x89PNG\r\n\x1a\n"):
        return False
    offset, compressed, expected, ended = 8, bytearray(), 0, False
    try:
        while offset + 12 <= len(data):
            size, kind = struct.unpack_from(">I4s", data, offset)
            if size > _IMAGE_BYTES or offset + size + 12 > len(data):
                return False
            payload = data[offset + 8:offset + 8 + size]
            crc = struct.unpack_from(">I", data, offset + 8 + size)[0]
            if binascii.crc32(kind + payload) & 0xffffffff != crc:
                return False
            if offset == 8:
                if kind != b"IHDR" or size != 13:
                    return False
                width, height, depth, color, compression, filtering, interlace = struct.unpack(">IIBBBBB", payload)
                channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color, 0)
                if not (0 < width <= 4096 and 0 < height <= 4096 and depth == 8 and channels):
                    return False
                if compression or filtering or interlace:
                    return False
                expected = height * (1 + width * channels)
                if expected > 32 * 1024**2:
                    return False
            elif kind == b"IHDR":
                return False
            if kind == b"IDAT":
                compressed.extend(payload)
            if kind == b"IEND":
                ended = size == 0 and offset + 12 == len(data)
                break
            offset += size + 12
        decoder = zlib.decompressobj()
        pixels = decoder.decompress(compressed, expected + 1)
        return ended and len(pixels) == expected and decoder.eof and not decoder.unused_data
    except (ValueError, struct.error, zlib.error):
        return False


def _images(raw: bytes) -> list[dict[str, str]]:
    """Treat the artifact channel as hostile and return only bounded valid PNGs."""
    try:
        values = json.loads(raw)
        if not isinstance(values, list) or len(values) > _IMAGE_COUNT:
            return []
        result = []
        for item in values:
            if not isinstance(item, dict):
                continue
            name, encoded = item.get("name"), item.get("data")
            if not isinstance(name, str) or not isinstance(encoded, str):
                continue
            if (not 0 < len(name) <= 128 or not name.endswith(".png") or
                    any(c in name for c in "/\\\x00") or any(ord(c) < 32 for c in name) or
                    len(encoded) > 4 * ((_IMAGE_BYTES + 2) // 3)):
                continue
            data = base64.b64decode(encoded, validate=True)
            if _valid_png(data):
                result.append({"name": name, "data": encoded})
        return result
    except (ValueError, TypeError, UnicodeError, RecursionError):
        return []


async def _kill(proc: asyncio.subprocess.Process) -> None:
    """Kill the bwrap session; its private PID namespace then kills all descendants."""
    if proc.returncode is not None:
        await proc.wait()
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    await proc.wait()


class StudioRunner:
    """Execute complete programs inside a dedicated Linux namespace sandbox."""

    def __init__(self, runtime_root: Path, python: Path, *, timeout_s: float = 120.0,
                 max_output_chars: int = 200000, bwrap: str = "bwrap", memory_mib: int = 6144) -> None:
        """Keep explicit runtime and resource configuration."""
        if not math.isfinite(timeout_s) or not 0 < timeout_s <= 3600:
            raise ValueError("timeout_s must be finite and in (0, 3600]")
        if isinstance(max_output_chars, bool) or not isinstance(max_output_chars, int) or not 128 <= max_output_chars <= 2_000_000:
            raise ValueError("max_output_chars must be an integer in [128, 2000000]")
        if not isinstance(memory_mib, int) or not 512 <= memory_mib <= 8192:
            raise ValueError("memory_mib must be in [512,8192]")
        self.memory_mib = memory_mib
        self.runtime_root = Path(runtime_root).absolute()
        self.python = Path(python).absolute()
        self.timeout_s = timeout_s
        self.max_output_chars = max_output_chars
        self.bwrap = bwrap

    def _command(self) -> list[str] | None:
        """Validate the explicit dedicated runtime, then construct a shell-free argv."""
        if sys.platform != "linux" or os.getuid() == 0:
            return None
        executable = shutil.which(self.bwrap)
        root = self.runtime_root.resolve()
        if (not executable or not root.is_dir() or root in (Path('/'), Path('/home'), Path.home()) or
                not self.python.is_file() or not self.python.resolve().is_relative_to(root) or
                not os.access(self.python, os.X_OK) or
                not (self.python.parent.parent / 'pyvenv.cfg').is_file()):
            return None
        if os.stat(executable).st_mode & (stat.S_ISUID | stat.S_ISGID):
            return None  # Only unprivileged user namespaces are supported.
        command = [executable, '--unshare-all', '--die-with-parent', '--new-session',
                   '--uid', '65534', '--gid', '65534', '--cap-drop', 'ALL', '--clearenv',
                   '--ro-bind', str(root), str(root)]
        for directory in _SYSTEM_LIBS:
            if Path(directory).is_dir():
                command += ['--ro-bind', directory, directory]
        # A copied system Python needs its dedicated stdlib at a standard path;
        # uv-managed Python is self-contained and does not require these aliases.
        for directory in ('usr/lib/python3.10', 'usr/lib/python3.11', 'usr/lib/python3.12', 'usr/lib/python3.13', 'usr/lib/python3.14'):
            if (root / directory).is_dir():
                command += ['--ro-bind', str(root / directory), '/' + directory]
        command += ['--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--tmpfs', '/work',
                    '--chdir', '/work']
        for key, value in {'PATH': str(self.python.parent), 'HOME': '/work', 'TMPDIR': '/tmp',
                           'LANG': 'C.UTF-8', 'MPLBACKEND': 'Agg', 'MPLCONFIGDIR': '/tmp/mpl',
                           'PYTHONNOUSERSITE': '1', 'PYTHONDONTWRITEBYTECODE': '1',
                           'OPENBLAS_NUM_THREADS': '1', 'OMP_NUM_THREADS': '1',
                           'MKL_NUM_THREADS': '1'}.items():
            command += ['--setenv', key, value]
        return command + ['--', str(self.python), '-I', '-u']

    def available(self) -> bool:
        """Probe actual namespace startup; installed bwrap alone is insufficient."""
        command = self._command()
        if command is None:
            return False
        try:
            return subprocess.run(command + ['-c', 'import os; assert os.getuid() == 65534'],
                                  env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                  timeout=5, start_new_session=True).returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            return False

    async def run(self, code: str, on_output: Callable[[str, str], None] | None = None) -> dict:
        """Run the source program and return bounded output and PNG artifacts.

        ``on_output``, when provided, receives incremental stdout/stderr chunks so
        long serial calculations can show progress while the job is still running.
        """
        if not isinstance(code, str) or not code.strip() or len(code.encode('utf-8')) > _MAX_SOURCE_BYTES:
            raise ValueError('code must be nonempty UTF-8 source of at most 1 MiB')
        started = time.monotonic()
        result = {"status": "failed", "stdout": "", "stderr": "Isolation unavailable",
                  "elapsed_s": 0.0, "images": []}
        command = self._command()
        if command is None:
            return result
        read_fd, write_fd = os.pipe2(os.O_CLOEXEC)
        artifact_reader = asyncio.StreamReader(limit=65536)
        transport = None
        proc = None
        buffers = [bytearray(), bytearray(), bytearray()]
        readers = []
        completed = None
        overflow = None
        exceeded = asyncio.Event()

        decoders = [codecs.getincrementaldecoder('utf-8')('replace') for _ in range(3)]

        async def read_stream(stream: asyncio.StreamReader, index: int, limit: int) -> None:
            """Drain continuously without ever buffering more than a fixed cap."""
            while chunk := await stream.read(16384):
                remaining = limit - len(buffers[index])
                kept = chunk[:max(0, remaining)]
                buffers[index].extend(kept)
                if len(chunk) > remaining:
                    exceeded.set()
                if on_output is not None and index < 2 and kept:
                    text = decoders[index].decode(kept)
                    if text:
                        on_output('stdout' if index == 0 else 'stderr', text)
            if on_output is not None and index < 2:
                text = decoders[index].decode(b'', final=True)
                if text:
                    on_output('stdout' if index == 0 else 'stderr', text)

        async def feed() -> None:
            """Send only program bytes, then close stdin; tolerate early job exit."""
            try:
                proc.stdin.write(code.encode('utf-8'))
                await proc.stdin.drain()
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                proc.stdin.close()

        try:
            loop = asyncio.get_running_loop()
            transport, _ = await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(artifact_reader),
                                                        os.fdopen(read_fd, 'rb', buffering=0))
            read_fd = -1
            spawn = asyncio.create_task(asyncio.create_subprocess_exec(
                *command, '-c', _BOOTSTRAP, str(write_fd), str(self.timeout_s), str(self.memory_mib),
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE, pass_fds=(write_fd,),
                env={'PATH': '/usr/bin:/bin'}, start_new_session=True))
            try:
                proc = await asyncio.shield(spawn)
            except asyncio.CancelledError:
                proc = await spawn  # Do not orphan a process when cancellation races spawn.
                raise
            os.close(write_fd)
            write_fd = -1
            # Byte budgets are deliberately stricter than Unicode character caps.
            readers = [asyncio.create_task(read_stream(proc.stdout, 0, self.max_output_chars)),
                       asyncio.create_task(read_stream(proc.stderr, 1, self.max_output_chars)),
                       asyncio.create_task(read_stream(artifact_reader, 2, _IMAGE_WIRE_BYTES)),
                       asyncio.create_task(feed())]
            completed = asyncio.gather(proc.wait(), *readers)
            overflow = asyncio.create_task(exceeded.wait())
            done, _ = await asyncio.wait((completed, overflow), timeout=self.timeout_s,
                                         return_when=asyncio.FIRST_COMPLETED)
            if not done:
                result['status'] = 'timeout'
                await _kill(proc)
            elif exceeded.is_set():
                await _kill(proc)
            else:
                result['status'] = 'ok' if proc.returncode == 0 else 'failed'
            overflow.cancel()
            await asyncio.gather(overflow, return_exceptions=True)
            await completed
            result['stdout'] = bytes(buffers[0]).decode('utf-8', 'replace')[:self.max_output_chars]
            result['stderr'] = bytes(buffers[1]).decode('utf-8', 'replace')[:self.max_output_chars]
            if exceeded.is_set():
                result['stderr'] = (result['stderr'] + '\nOutput limit exceeded')[-self.max_output_chars:]
            if result['status'] == 'timeout':
                result['stderr'] = (result['stderr'] + '\nExecution timed out')[-self.max_output_chars:]
            result['images'] = _images(bytes(buffers[2])) if buffers[2] else []
        except OSError as exc:
            result['stderr'] = f'Isolation startup failed: {exc}'[:self.max_output_chars]
        finally:
            if proc is not None:
                await _kill(proc)
            if overflow is not None:
                overflow.cancel()
                await asyncio.gather(overflow, return_exceptions=True)
            # After namespace death, drain EOF before closing transports. Merely
            # cancelling readers can leave asyncio subprocess pipes alive.
            await asyncio.gather(*readers, return_exceptions=True)
            if completed is not None:
                await asyncio.gather(completed, return_exceptions=True)
            if transport is not None:
                transport.close()
            for fd in (read_fd, write_fd):
                if fd >= 0:
                    os.close(fd)
            result['elapsed_s'] = round(time.monotonic() - started, 3)
        return result


__all__ = ['StudioRunner']
