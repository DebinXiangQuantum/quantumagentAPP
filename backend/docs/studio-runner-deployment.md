# StudioRunner deployment

The optional studio endpoint runs submitted **complete Python/QCL programs** in Linux unprivileged
bubblewrap namespaces. Results are measured subprocess output, with no fabricated QCL
results. It never executes a submitted program on the platform interpreter. Windows,
root execution, missing/privileged bubblewrap, a Python outside the configured runtime,
or denied user namespaces fail closed. `available()` probes actual sandbox startup;
it does not claim that QCL imports or chemistry calculations have been validated.

## Dedicated runtime

Use a separate, unprivileged execution UID and a dedicated runtime directory containing
only public Qchemflow source, the Python distribution and its venv/dependencies. Do not
put platform source, `.env`, API keys, SSH material, user files, caches with credentials,
or writable symlink targets into that runtime. Make it owned by a different deployment
UID and not writable by the execution service. The runtime is mounted read-only;
read-only mounts do not make secret content safe to expose.

Pass explicit absolute `runtime_root` and `python` paths. `python` must be the venv's
`bin/python` with `pyvenv.cfg` in the venv root. Its resolved executable must remain
inside `runtime_root`; absolute symlinks to a uv-managed interpreter **inside** this
directory work. Install editable QCL against a source path inside the same directory.
The runtime is mounted at the same absolute path, preserving editable-install paths.

Only these public host dynamic-library paths are also shared read-only when present:
`/usr/lib/x86_64-linux-gnu`, `/lib/x86_64-linux-gnu`, `/lib64`. No host `/`, `/home`,
`/etc`, full `/usr`, platform directory or writable job directory is mounted. uv's
standalone interpreter should keep its standard library inside the runtime. A copied
system Python can instead use `runtime_root/usr/lib/python3.10` through `python3.14`;
the runner maps only that dedicated standard library to its expected standard path.
No host fonts or font configuration are shared; Matplotlib's bundled fonts work.

### Application settings

Edit the existing `[chemflow]` section of the platform configuration. The empty
`studio_runtime_root` in the checked-in config disables execution. For example

```toml
[chemflow]
enabled = true
studio_runtime_root = "/srv/qcl-runtime"
studio_python = "venv/bin/python"
studio_bwrap = "/usr/bin/bwrap"
studio_memory_mib = 6144
qcl_timeout_seconds = 120
max_output_chars = 200000
```

`QAP_STUDIO_RUNTIME_ROOT` and `QAP_STUDIO_BWRAP` override their corresponding paths.
A working Agent interpreter alone does not enable this endpoint. Use a non-root Linux
account, Python 3.11, Qchemflow including its Rust extension and CPU PySCF support, and
Matplotlib for plots. Keep Python, the venv and installed source inside the dedicated
directory. Use a clean install without editable references outside that directory.
Probe with the tests below before connecting a user-facing client.

The authenticated `POST /api/v1/chemflow/studio/runs` accepts only `{"code": "..."}`.
The limit is 200 KiB of UTF-8 source. Poll `GET /api/v1/chemflow/studio/runs/{run_id}`
and cancel with `POST /api/v1/chemflow/studio/runs/{run_id}/cancel`. Status and cancellation
use the same tenant as submission. The process holds at most two active jobs, one per
tenant, and the latest 16 finished results for up to 15 minutes. Use a single API process
for this local mode. Restarting it clears those results. Multiple workers require shared
job storage, process management, routing and quotas.

### Result format

Plain output and errors are rendered as text. For interactive plots print one line per
series. Begin the line with `QAP_SERIES ` followed by JSON with string fields `title`,
`xLabel`, `yLabel` and a nonempty array `points`. Supply finite numbers `x` and `y`
per point and optionally a string `label` and a complete XYZ string `xyz`. For a stretch
scan where the bonding must stay fixed, also supply a zero-based `moleculeIndex` into
the QCL source of **that run**. The element order must match. See
[the N₂ program](../../frontend/src/components/molecule-studio/samples/files/qcl/n2_curve.py).
Program output is untrusted. A successful process exit does not certify the scientific
accuracy or provenance of printed data.

## Boundaries and limits

Each run has separate network, PID, user, IPC, UTS and mount namespaces. A new tmpfs
`/work` and `/tmp` disappear when the namespace dies. Source is written verbatim only
inside `/work`, supporting `inspect.getsource`, QCL decorators and `__main__` semantics.
The environment is built from a fixed public whitelist; platform variables and inherited
file descriptors are not passed. No network is shared. Child Python programs inherit
the venv path, clean environment and hard resource limits.

Per-run wall-clock timeout is 120 seconds by default (maximum 3600). The internal runner also enforces a 1 MiB source cap. stdout and stderr are each captured with a fixed byte budget no greater than
`max_output_chars`; overflow terminates the job and returns `failed`. Hard inherited
rlimits apply to virtual address space **per process** (512 to 8192 MiB, default 2048), 128 processes for the execution
real UID, 128 open descriptors, 16 MiB per file, CPU seconds equal to the rounded wall
timeout, and no core dumps. The process cap is shared with other processes under that
host UID. `OMP`, MKL and OpenBLAS each default to one thread.

**Deployment must enforce a service/container cgroup memory and process ceiling**,
for example `MemoryMax=3G`, `MemorySwapMax=0`, `TasksMax=128` in an appropriate systemd
unit. A dedicated unit/cgroup per worker bounds that worker; a shared unit bounds all
its jobs together. These limits are an operator responsibility: rlimits do not bound
aggregate descendant memory, total tmpfs storage or cumulative child CPU. Bubblewrap
0.6.1 cannot give tmpfs a size here. For hostile multi-tenant service, route jobs through
separately limited workers or per-job containers/cgroups. Do not represent this module
alone as providing aggregate per-job memory quotas or a VM boundary.

Matplotlib uses Agg. `plt.show()` saves open figures to `/work/studio-figure-N.png`;
top-level PNGs explicitly saved in `/work` are also collected. Collection examines at
most 128 directory entries and returns at most eight images, each at most 2 MiB raw
(16 MiB raw total). Images must be noninterlaced, 8-bit PNG, at most 4096 by 4096 pixels,
and at most 32 MiB decompressed. The artifact pipe is capped at 24 MiB. Parent-side
checks validate JSON shapes, safe filenames, strict base64, PNG chunks/CRC, dimensions
and bounded decompression. Symbolic links, FIFOs and nonregular files are skipped;
dirfd/O_NOFOLLOW/O_NONBLOCK prevent link-swap and blocking-file attacks. Returned image
`data` contains bare base64, without a data URL prefix. All child output remains untrusted.

## Verification

Run from the backend directory using its test venv and a disposable isolated CPU runtime.

```sh
STUDIO_TEST_RUNTIME=/srv/qcl-runtime BWRAP=/usr/bin/bwrap \
python -m pytest -q tests/test_studio_runs.py tests/test_qcl_runtime.py checks/studio_isolation.py
```

The isolation checks exercise real namespace startup, read-only mounts, environment
and network separation, bounded output, child cleanup, invalid image handling and
Matplotlib capture. They are separate from the ordinary API suite because they require
a working unprivileged Linux sandbox. Independently run the N₂ curve in the application
to verify that QCL and its extension load, all eight points appear and the PNG is
visible. Test four-ring thiophene before enabling the larger examples. The default
2048 MiB per-process address space was insufficient for two four-ring examples in
the local Python 3.11 CPU environment. All 12 scripts completed with 6144 MiB.
