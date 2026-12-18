"""Measured Linux isolation checks; configure STUDIO_TEST_RUNTIME and BWRAP."""

import asyncio
import base64
import importlib.util
import json
import os
from pathlib import Path
import time

import pytest


def test_isolated_runner_module_is_available():
    """The new isolation entry point must exist before it can be wired to REST."""
    assert (Path(__file__).parents[1] / "src/qap/agents/studio_runner.py").is_file()


@pytest.fixture
def runner():
    """Load the candidate directly, without needing the platform dependencies."""
    path = Path(__file__).parents[1] / "src/qap/agents/studio_runner.py"
    assert path.exists(), "the isolated StudioRunner module is not implemented"
    spec = importlib.util.spec_from_file_location("studio_runner", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    root = Path(os.environ["STUDIO_TEST_RUNTIME"])
    return module.StudioRunner(root, root / "venv/bin/python", timeout_s=3,
                               bwrap=os.environ["BWRAP"])


def test_dependencies_and_invalid_configuration(runner):
    """Dependency discovery fails closed for a missing sandbox or escaping Python."""
    assert runner.available()
    cls = type(runner)
    assert not cls(runner.runtime_root, Path("/usr/bin/python3"), bwrap="missing-bwrap").available()
    assert not cls(runner.runtime_root, Path("/usr/bin/python3"), bwrap=runner.bwrap).available()
    with pytest.raises(ValueError):
        cls(runner.runtime_root, runner.python, timeout_s=float("nan"))


@pytest.mark.asyncio
async def test_memory_limit_is_server_owned(runner):
    """Larger reviewed examples may need extra per-process virtual memory."""
    cls = type(runner)
    with pytest.raises(ValueError):
        cls(runner.runtime_root, runner.python, memory_mib=0)
    high = cls(runner.runtime_root, runner.python, memory_mib=6144, bwrap=runner.bwrap)
    result = await high.run('import resource; print(resource.getrlimit(resource.RLIMIT_AS)[0])')
    assert result['stdout'].strip() == str(6144 * 1024**2)


@pytest.mark.asyncio
async def test_complete_program_and_streams(runner):
    """Execute the source unchanged, including __main__ and stderr."""
    result = await runner.run("import sys\nif __name__ == '__main__':\n print('hello')\n print('error', file=sys.stderr)")
    assert result["status"] == "ok", result
    assert result["stdout"] == "hello\n"
    assert result["stderr"] == "error\n"
    assert result["images"] == []
    assert 0 < result["elapsed_s"] < 3


@pytest.mark.asyncio
async def test_sandbox_has_no_host_files_secrets_or_network(runner, monkeypatch, tmp_path):
    """Probe real filesystem, environment, network and read-only runtime boundaries."""
    secret = tmp_path / "platform-secret"
    secret.write_text("private")
    monkeypatch.setenv("PLATFORM_API_KEY", "secret")
    code = f'''import os, socket, pathlib, json
assert 'PLATFORM_API_KEY' not in os.environ
assert not pathlib.Path({str(secret)!r}).exists()
assert not pathlib.Path({str(Path.home() / '.ssh')!r}).exists()
assert not pathlib.Path('/etc/passwd').exists()
try:
 pathlib.Path({str(runner.runtime_root / 'should-not-exist')!r}).write_text('bad')
 raise AssertionError('runtime writable')
except OSError:
 pass
s = socket.socket(); s.settimeout(.2)
try:
 s.connect(('1.1.1.1',443))
 raise AssertionError('network available')
except OSError:
 pass
print(os.getcwd())
'''
    result = await runner.run(code)
    assert result["status"] == "ok", result
    assert result["stdout"] == "/work\n"


@pytest.mark.asyncio
async def test_failures_and_no_fallback(runner):
    """Missing isolation refuses execution; Python errors retain useful tracebacks."""
    result = await runner.run("raise RuntimeError('real traceback')")
    assert result["status"] == "failed"
    assert "real traceback" in result["stderr"]
    broken = type(runner)(runner.runtime_root, runner.python, bwrap="no-such-bwrap")
    assert (await broken.run("print('must never execute')"))["status"] == "failed"
    with pytest.raises(ValueError):
        await runner.run(" ")


@pytest.mark.asyncio
async def test_timeout_and_bounded_output(runner):
    """Terminate stalled jobs and stop runaway output at a bounded budget."""
    quick = type(runner)(runner.runtime_root, runner.python, timeout_s=.3,
                         max_output_chars=1000, bwrap=runner.bwrap)
    result = await quick.run("import time; print('start', flush=True); time.sleep(20)")
    assert result["status"] == "timeout", result
    assert result["elapsed_s"] < 2
    result = await quick.run("import os\nwhile True: os.write(1, b'x'*10000)")
    assert result["status"] == "failed", result
    assert len(result["stdout"]) <= 1000
    assert "limit" in result["stderr"].lower()


@pytest.mark.asyncio
async def test_cancel_kills_entire_namespace(runner):
    """Cancellation propagates and reaps a child that creates its own session."""
    import uuid
    marker = "studio-cancel-" + uuid.uuid4().hex
    code = ("import subprocess,sys,time\n"
            f"subprocess.Popen([sys.executable, '-c', 'import time;time.sleep(30)', {marker!r}], start_new_session=True)\n"
            "time.sleep(30)")
    task = asyncio.create_task(runner.run(code))

    def marked_pids():
        """Find the actual host PIDs of this test's detached namespace child."""
        result = []
        for file in Path('/proc').glob('[0-9]*/cmdline'):
            try:
                if marker.encode() in file.read_bytes():
                    result.append(int(file.parent.name))
            except (OSError, ValueError):
                pass
        return result

    for _ in range(100):
        if marked_pids():
            break
        await asyncio.sleep(.01)
    assert marked_pids(), "the detached child must start before testing cancellation"
    started = time.monotonic()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert time.monotonic() - started < 2
    assert not marked_pids(), "a detached subprocess survived cancellation"
    # No host-bound work directory or job files exist, even after cancellation.
    assert not (runner.runtime_root / "work").exists()


@pytest.mark.asyncio
async def test_images_show_savefig_and_malicious_files(runner):
    """Return valid PNG only, without following symlinks or blocking on FIFOs."""
    result = await runner.run("""import os
import matplotlib.pyplot as plt
plt.plot([0,1],[1,0]); plt.show()
plt.savefig('saved.png')
os.symlink('saved.png', 'linked.png')
os.mkfifo('fifo.png')
open('invalid.png','wb').write(b'not PNG')
""")
    assert result["status"] == "ok", result
    assert len(result["images"]) == 2, result
    assert "saved.png" in {item["name"] for item in result["images"]}
    assert all(base64.b64decode(item["data"]).startswith(b'\x89PNG\r\n\x1a\n') for item in result["images"])


@pytest.mark.asyncio
async def test_resource_limits_and_child_python(runner):
    """Memory, process, fd and file limits are hard bounds inherited by children."""
    result = await runner.run("""import json, os, resource, subprocess, sys
limits = {name: resource.getrlimit(getattr(resource, 'RLIMIT_'+name)) for name in ['AS','NPROC','NOFILE','FSIZE','CPU']}
assert all(0 < pair[0] == pair[1] for pair in limits.values())
assert limits['AS'][1] <= 4 * 1024**3
assert limits['NPROC'][1] <= 128
assert limits['FSIZE'][1] <= 16*1024**2
assert os.getuid() != 0
try:
 resource.setrlimit(resource.RLIMIT_AS, (resource.RLIM_INFINITY, resource.RLIM_INFINITY))
 raise AssertionError('resource limit can be raised')
except (ValueError, PermissionError):
 pass
print(subprocess.check_output([sys.executable,'-c','print(42)']).decode().strip())
try:
 block = bytearray(5*1024**3)
 raise AssertionError('memory limit did not apply')
except MemoryError:
 print('memory-limited')
""")
    assert result["status"] == "ok", result
    assert result["stdout"] == "42\nmemory-limited\n"


@pytest.mark.asyncio
async def test_process_creation_is_actually_limited(runner):
    """A real fork loop must hit the hard process ceiling and cleanly reap children."""
    result = await runner.run("""import os, signal, time
children=[]
try:
 for number in range(256):
  try:
   pid=os.fork()
  except OSError:
   print('process-limited'); break
  if pid == 0:
   time.sleep(20); os._exit(0)
  children.append(pid)
 else:
  raise AssertionError('no process limit')
finally:
 for pid in children:
  os.kill(pid,signal.SIGKILL)
 for pid in children:
  os.waitpid(pid,0)
""")
    assert result["status"] == "ok", result
    assert result["stdout"] == "process-limited\n"


@pytest.mark.asyncio
async def test_temporary_files_do_not_cross_jobs(runner):
    """Each execution has fresh writable namespaces; runtime stays read-only."""
    assert (await runner.run("open('private','w').write('value')"))["status"] == "ok"
    result = await runner.run("from pathlib import Path; assert not Path('private').exists()")
    assert result["status"] == "ok", result


@pytest.mark.asyncio
async def test_source_introspection_and_main_module(runner):
    """QCL decorators and multiprocessing can inspect complete program functions."""
    result = await runner.run("""import inspect, sys
def workflow_function():
 return 42
assert sys.modules['__main__'].workflow_function is workflow_function
assert 'return 42' in inspect.getsource(workflow_function)
print('introspection-ok')
""")
    assert result['status'] == 'ok', result
    assert result['stdout'] == 'introspection-ok\n'


def test_artifact_protocol_rejects_hostile_inputs(runner):
    """Malformed streams, oversized dimensions and spoofed PNG headers stay untrusted."""
    decode = runner.run.__globals__['_images']
    assert decode(b'{broken') == []
    assert decode(b'[' * 10000) == []
    assert decode(json.dumps([{'name': '../secret.png','data': 'a'}]).encode()) == []
    assert decode(json.dumps([{'name': 'fake.png','data': base64.b64encode(b'\x89PNG\r\n\x1a\n').decode()}]).encode()) == []
