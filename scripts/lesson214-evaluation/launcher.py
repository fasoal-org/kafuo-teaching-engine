#!/usr/bin/env python3
"""Start the pinned Lesson 214 lane. This command never submits a generation."""

from __future__ import annotations

import argparse
import base64
import json
import os
from pathlib import Path
import re
import signal
import socket
import stat
import subprocess
import sys
import time
from urllib.parse import urlsplit

SIGN_OFF = "lesson-214-ge-independent-and-owner-approved"
ENGINE_DB = "/openmaic_wave3_lesson214"
BACKEND_DB = "/zakrly_wave3_lesson214"
BROKER_DB = "/0"
BACKEND_ORIGIN = "http://127.0.0.1:47131"
ENGINE_ORIGIN = "http://127.0.0.1:47132"
LOOPBACK_PROFILE = """(version 1)
(allow default)
(deny network*)
(allow network-bind (local ip "localhost:*"))
(allow network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow network* (local unix-socket))
"""

# Service tokens below are private, freshly generated loopback credentials.
# Never forward the caller's process environment to either service.
PROVIDER_KEY = re.compile(
    r"(?:API_?KEY|ACCESS_KEY(?:_ID)?|SECRET_KEY|BEARER_TOKEN|CREDENTIALS)(?:$|_)", re.I
)
LIVE_FILE = re.compile(r"^\.env(?:\.|$)")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def read_private_json(path: Path):
    metadata = path.lstat()
    require(
        stat.S_ISREG(metadata.st_mode)
        and metadata.st_uid == os.getuid()
        and metadata.st_mode & 0o077 == 0,
        "Use a regular private JSON file owned by the current user with mode 0600",
    )
    return json.loads(path.read_text())


def read_config(path):
    config = read_private_json(path)
    expected = {
        "backendDatabaseUrl", "backendSyncDatabaseUrl", "engineDatabaseUrl", "redisUrl",
        "backendEngineOrigin", "engineOrigin", "serviceKey", "webhookSecret",
        "jwtSecret", "mfaKey", "pins",
    }
    require(
        type(config) is dict
        and expected <= set(config) <= expected | {"backendObjectStore", "reviewedHeads"},
        "Unexpected launcher configuration",
    )
    return config


def exact_local_url(raw, schemes, name):
    require(type(raw) is str, "Expected an absolute loopback connection URL")
    url = urlsplit(raw)
    require(
        url.scheme in schemes and url.hostname == "127.0.0.1" and url.port
        and url.path == name and not url.query and not url.fragment,
        "Service or database address does not match the isolated loopback lane",
    )
    return url


def validate_config(config, *, probe):
    backend = exact_local_url(
        config["backendDatabaseUrl"], {"postgresql+asyncpg"}, BACKEND_DB
    )
    backend_sync = exact_local_url(
        config["backendSyncDatabaseUrl"], {"postgresql+psycopg2"}, BACKEND_DB
    )
    engine = exact_local_url(config["engineDatabaseUrl"], {"postgresql"}, ENGINE_DB)
    broker = exact_local_url(config["redisUrl"], {"redis"}, BROKER_DB)
    require(
        backend.netloc == backend_sync.netloc and backend.port == engine.port
        and backend.username and engine.username and backend.username != engine.username
        and backend.password and engine.password,
        "Use matching Backend connections and a separate Engine role in the isolated cluster",
    )
    require(
        len({backend.port, broker.port, 47131, 47132}) == 4,
        "Use separate loopback listener ports for the services, database, and broker",
    )
    require(
        config["engineOrigin"] == ENGINE_ORIGIN
        and config["backendEngineOrigin"] == config["engineOrigin"],
        "Backend must target the guarded Engine listener",
    )
    for key in ("serviceKey", "webhookSecret", "jwtSecret"):
        require(
            isinstance(config[key], str) and re.fullmatch(r"[a-f0-9]{48,128}", config[key]),
            "Use independent, generated service secrets for the local lane",
        )
    require(
        len(set(config[key] for key in ("serviceKey", "webhookSecret", "jwtSecret"))) == 3,
        "Use distinct service, webhook, and Backend token credentials",
    )
    require(
        isinstance(config["mfaKey"], str)
        and len(base64.urlsafe_b64decode(config["mfaKey"])) == 32,
        "Use a test-local Backend MFA encryption key",
    )
    pins = config["pins"]
    require(
        type(pins) is dict
        and set(pins) == {"actorRef", "requestDigest", "limitMicros", "requestBoundsMicros"}
        and isinstance(pins["actorRef"], str)
        and re.fullmatch(r"[1-9]\d*", pins["actorRef"])
        and isinstance(pins["requestDigest"], str)
        and re.fullmatch(r"[a-f0-9]{64}", pins["requestDigest"])
        and type(pins["limitMicros"]) is int and 0 < pins["limitMicros"] <= 2**53 - 1
        and type(pins["requestBoundsMicros"]) is dict
        and all(type(v) is int and 0 < v <= 2**53 - 1 for v in pins["requestBoundsMicros"].values()),
        "The isolated request must pin staff, semantic digest, and integer USD micros",
    )
    for key in pins["requestBoundsMicros"]:
        route = json.loads(key)
        require(
            isinstance(route, list)
            and ((len(route) == 3 and route[0] == "model")
                 or (len(route) == 4 and route[0] == "tts"))
            and all(isinstance(part, str) and part.strip() for part in route)
            and json.dumps(route, ensure_ascii=False, separators=(",", ":")) == key,
            "Use canonical model or voice route keys",
        )
    if probe:
        require("backendObjectStore" not in config, "Probe uses its isolated fixture source")
    else:
        heads = config.get("reviewedHeads")
        require(
            type(heads) is dict
            and set(heads) == {"engine", "backend"}
            and all(isinstance(head, str) and re.fullmatch(r"[a-f0-9]{40}", head)
                    for head in heads.values()),
            "Owner launch needs the full reviewed Engine and Backend commit IDs",
        )
        storage = config.get("backendObjectStore")
        require(
            type(storage) is dict
            and set(storage) == {"endpoint", "bucket", "region", "accessKey", "secretKey"}
            and all(isinstance(value, str) and value.strip() for value in storage.values()),
            "Owner launch needs the isolated Backend object store",
        )
        endpoint = urlsplit(storage["endpoint"])
        require(
            endpoint.scheme == "http"
            and endpoint.hostname == "127.0.0.1"
            and endpoint.port
            and endpoint.port not in {backend.port, broker.port, 47131, 47132}
            and endpoint.path in ("", "/")
            and not (endpoint.query or endpoint.fragment or endpoint.username or endpoint.password),
            "The Backend object store must be an independent loopback listener",
        )
        require(
            re.fullmatch(r"wave3-lesson214-[a-z0-9-]+", storage["bucket"]),
            "Use a dedicated Lesson 214 storage bucket",
        )
        require(
            any(key.startswith('["model",') for key in pins["requestBoundsMicros"])
            and any(key.startswith('["tts",') for key in pins["requestBoundsMicros"]),
            "Owner launch needs reviewed model and voice limits",
        )


def require_no_dotenv(directory, *, allow_example=True):
    require(
        not directory.exists() or not any(
            (not allow_example or item.name != ".env.example") and LIVE_FILE.match(item.name)
            for item in directory.iterdir()
        ),
        "Launch only from a private directory without dotenv files or links",
    )


def require_reviewed_checkout(source, head, label):
    def git(*args):
        completed = subprocess.run(
            [
                "/usr/bin/git", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
                "-C", str(source), *args,
            ],
            env={"PATH": os.defpath, "GIT_OPTIONAL_LOCKS": "0"},
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=False,
        )
        require(completed.returncode == 0, f"Owner launch needs the reviewed {label} checkout")
        return completed.stdout

    require(
        Path(os.fsdecode(git("rev-parse", "--show-toplevel")).rstrip("\n")).resolve() == source,
        f"Owner launch needs the {label} repository root",
    )
    require(
        git("rev-parse", "--verify", "HEAD^{commit}").strip() == head.encode(),
        f"The {label} checkout does not match its reviewed commit",
    )
    # These index flags can suppress changes to tracked source in git status.
    entries = git("ls-files", "-v", "-z").split(b"\0")
    require(
        not any(entry[:1] == b"S" or entry[:1].islower() for entry in entries),
        f"The {label} checkout has hidden tracked changes or sparse paths",
    )
    require(
        not git("status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none"),
        f"The {label} checkout has local changes",
    )


def require_private_dir(path):
    info = path.lstat()
    require(
        stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and info.st_mode & 0o077 == 0,
        "The isolated run directory must be a private directory owned by the current user",
    )


def child_environments(config, backend_source, engine_source, lane, provider_env):
    common = {
        "PATH": os.defpath,
        "LANG": "en_US.UTF-8",
        "CI": "true",
        "TEACHING_ENGINE_SERVICE_KEY": config["serviceKey"],
        "TEACHING_ENGINE_WEBHOOK_SECRET": config["webhookSecret"],
    }
    backend = dict(
        common,
        APP_ENV="dev",
        PYTHON_DOTENV_DISABLED="1",
        PYTHONDONTWRITEBYTECODE="1",
        PYTHONPATH=os.pathsep.join([str(backend_source), str(lane)]),
        DATABASE_URL=config["backendDatabaseUrl"],
        DATABASE_URL_SYNC=config["backendSyncDatabaseUrl"],
        REDIS_URL=config["redisUrl"],
        JWT_SECRET_KEY=config["jwtSecret"],
        MFA_ENCRYPTION_KEY=config["mfaKey"],
        TEACHING_ENGINE_ENABLED="true",
        TEACHING_ENGINE_BASE_URL=config["engineOrigin"],
        TEACHING_ENGINE_PUBLIC_ORIGIN=config["engineOrigin"],
        TEACHING_SKILLS_GOVERNANCE_ENABLED="true",
        OTP_NOTIFICATION_PROVIDER="logging",
        EVENT_OUTBOX_DISPATCHER_ENABLED="false",
        PUSH_DELIVERY_DISPATCHER_ENABLED="false",
        REMINDER_SCHEDULER_ENABLED="false",
    )
    if storage := config.get("backendObjectStore"):
        backend.update(
            S3_ENDPOINT_URL=storage["endpoint"],
            S3_BUCKET_NAME=storage["bucket"],
            S3_REGION=storage["region"],
            S3_ACCESS_KEY_ID=storage["accessKey"],
            S3_SECRET_ACCESS_KEY=storage["secretKey"],
        )
    engine = dict(
        common,
        PATH=str(Path(engine_source) / "node_modules" / ".bin") + os.pathsep + os.defpath,
        NEXT_TELEMETRY_DISABLED="1",
        DATABASE_URL=config["engineDatabaseUrl"],
        REDIS_URL=config["redisUrl"],
        TEACHING_ENGINE_WEBHOOK_URL=f"{BACKEND_ORIGIN}/api/v2/integrations/teaching-engine/webhooks",
        TEACHING_ENGINE_ALLOW_INSECURE_LOCAL_WEBHOOK="true",
        TEACHING_PACKAGE_ALLOW_HTTP_PDF="true",
        TEACHING_SUBJECT_ROUTING="enforced",
        OPENMAIC_CLASSROOMS_DIR=str(lane / "classrooms"),
        WAVE3_LESSON214_EVALUATION=json.dumps(config["pins"], ensure_ascii=False, separators=(",", ":")),
    )
    engine.update(provider_env)
    return backend, engine


def assert_free(port):
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", port))
        except OSError as err:
            raise ValueError("A Lesson 214 service listener is already using its pinned port") from err


def wait_ready(processes):
    expires = time.monotonic() + 180
    while time.monotonic() < expires:
        for process in processes:
            require(process.poll() is None, f"Local service exited early with status {process.returncode}")
        try:
            for port in (47131, 47132):
                with socket.create_connection(("127.0.0.1", port), 0.25):
                    pass
            return
        except OSError:
            time.sleep(0.25)
    raise ValueError("The pinned local services did not start")


def serve(args):
    require(sys.platform == "darwin", "This launcher requires macOS loopback process isolation")
    config = read_config(args.config)
    probe = args.mode == "probe"
    validate_config(config, probe=probe)
    for key, value in os.environ.items():
        # Block inherited providers and environment-file loading. Probe keys
        # must be absent, so even an accidentally exported live key refuses.
        require(not (value and PROVIDER_KEY.search(key)), "Remove inherited provider credentials")
        require(
            not (value and (key in {"NODE_OPTIONS", "BASH_ENV", "ENV"}
                            or key.startswith(("DOTENV_", "ENV_FILE")))),
            "Remove inherited environment loading hooks",
        )
    lane = args.run_dir.resolve(strict=True)
    engine_source = args.engine_copy.resolve(strict=True)
    backend_source = args.backend_source.resolve(strict=True)
    backend_python = args.backend_python.absolute()
    require(backend_python.is_file(), "Supply the isolated Backend virtualenv interpreter")
    node = args.node.resolve(strict=True)
    require_private_dir(lane)
    require(engine_source.parent == lane, "Use a disposable Engine copy inside the run directory")
    require_no_dotenv(lane)
    require_no_dotenv(engine_source)
    require(not any((lane / x).is_symlink() for x in ("classrooms", "backend-runtime")),
            "Do not link the isolated storage directories")
    require_no_dotenv(lane / "backend-runtime", allow_example=False)
    provider_env = {}
    if probe:
        require(args.provider_env is None, "Probe or rehearsal cannot load provider credentials")
        require((lane / "lesson214_probe_backend.py").is_file()
                and not (lane / "lesson214_probe_backend.py").is_symlink(),
                "Probe needs its local fixture module")
    else:
        require(os.environ.get("WAVE3_GE_SIGNOFF") == SIGN_OFF,
                "Owner launch needs the reviewed Lesson 214 sign-off")
        heads = config["reviewedHeads"]
        require_reviewed_checkout(engine_source, heads["engine"], "Engine")
        require_reviewed_checkout(backend_source, heads["backend"], "Backend")
        require(args.provider_env is not None, "Provide an explicit owner-only private key file")
        provider_env = read_private_json(args.provider_env)
        require(
            isinstance(provider_env, dict) and provider_env
            and all(
                re.fullmatch(r"[A-Z][A-Z0-9_]*_API_KEY", name) and isinstance(value, str) and value
                for name, value in provider_env.items()
            ),
            "Explicit owner key file can contain provider API key names only",
        )
    backend_env, engine_env = child_environments(
        config, backend_source, engine_source, lane, provider_env
    )
    # The isolated probe has no provider egress, including requests missed by
    # application proxies. The owner Engine may use its explicit provider keys.
    profile = lane / "lesson214-loopback.sb"
    with profile.open("x") as stream:
        stream.write(LOOPBACK_PROFILE)
    for path in ("classrooms", "backend-runtime"):
        (lane / path).mkdir(mode=0o700, exist_ok=True)
    for port in (47131, 47132):
        assert_free(port)

    engine_command = [str(node), str(engine_source / "node_modules/next/dist/bin/next"), "dev",
                      "--hostname", "127.0.0.1", "--port", "47132"]
    specs = (
        (
            "backend",
            [str(backend_python), "-m", "uvicorn",
             "lesson214_probe_backend:app" if probe else "app.main:app",
             "--host", "127.0.0.1", "--port", "47131", "--no-access-log"],
            lane / "backend-runtime", backend_env, True,
        ),
        (
            "backend-worker",
            [str(backend_python), "-m", "arq", "app.workers.topology.data_plane.AiGenerationWorkerSettings"],
            lane / "backend-runtime", backend_env, True,
        ),
        # Next runs the real Engine attempt worker via the generation route's
        # after() and the reconciliation worker via the instrumentation hook.
        ("engine-and-worker", engine_command, engine_source, engine_env, probe),
    )
    processes = []

    def halt(_signum, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, halt)
    try:
        for name, command, cwd, environment, confined in specs:
            if confined:
                command = ["/usr/bin/sandbox-exec", "-f", str(profile), *command]
            with (lane / f"{name}.log").open("xb") as log:
                processes.append(subprocess.Popen(
                    command, cwd=cwd, env=environment, stdin=subprocess.DEVNULL,
                    stdout=log, stderr=log, start_new_session=True,
                ))
        wait_ready(processes)
        print("Lesson 214 isolated service listeners started", flush=True)
        while not any(process.poll() is not None for process in processes):
            time.sleep(0.5)
        raise ValueError("A local service stopped")
    except KeyboardInterrupt:
        return
    finally:
        for process in processes:
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        for process in processes:
            try:
                process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("probe", "owner"))
    for name in ("config", "run-dir", "engine-copy", "backend-source", "backend-python", "node"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--provider-env", type=Path)
    args = parser.parse_args()
    try:
        serve(args)
    except (OSError, ValueError) as error:
        # Validation messages are fixed. Do not print a DSN or secret on an error.
        print(f"Lesson 214 launcher refused: {error}" if type(error) is ValueError
              else "Lesson 214 launcher could not start", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
