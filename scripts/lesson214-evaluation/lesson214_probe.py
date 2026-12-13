#!/usr/bin/env python3
"""Exercise the isolated Backend and guarded Engine's HTTP admission paths."""

import asyncio
from copy import deepcopy
import json
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener

import asyncpg

from launcher import read_config, validate_config
from lesson214_probe_backend import snapshot, SWITCHES, ADMIN_INPUT, ROOT

ENGINE = "http://127.0.0.1:47132/api/teaching-packages/generate"
BACKEND = (
    "http://127.0.0.1:47131/api/v2/admin/learning-items/"
    "214/teaching-package/generations?tenant_id=7"
)


def send(url, body, token, **headers):
    request = Request(
        url,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + token, **headers},
        method="POST",
    )
    try:
        with build_opener(ProxyHandler({})).open(request, timeout=180) as response:
            return response.status, json.load(response)
    except HTTPError as response:
        try:
            return response.code, json.load(response)
        except ValueError:
            return response.code, {}


def negative_probes(config):
    cases = {
        "otherItem": ("learningItem", "id", "215"),
        "otherTenant": ("tenantContext", "tenantId", "8"),
        "otherDigest": ("learningItem", "title", "غير مطابق"),
    }
    matching = snapshot(config["pins"]["actorRef"], SWITCHES).request.to_wire()
    results = {}
    for name in (*cases, "missingActor"):
        body = deepcopy(matching)
        body["requestId"] = "ge1-probe-" + name
        if name in cases:
            group, key, value = cases[name]
            body[group][key] = value
        else:
            body.pop("actorRef")
        status, payload = send(ENGINE, body, config["serviceKey"])
        error = payload.get("error", {})
        result = {"status": status, "code": error.get("code"), "message": error.get("message")}
        results[name] = result
        print(json.dumps({name: result}), flush=True)
    for name, result in results.items():
        if name == "missingActor":
            assert result["status"] == 400 and result["code"] == "ACTOR_REQUIRED", result
        else:
            assert result["status"] == 400 and result["code"] == "INVALID_REQUEST" and "pinned Lesson 214" in result["message"], result
    return results


async def read_proof(config, reply):
    backend = await asyncpg.connect(config["backendSyncDatabaseUrl"].replace("+psycopg2", ""))
    engine = await asyncpg.connect(config["engineDatabaseUrl"])
    try:
        command = await backend.fetchrow(
            "SELECT te_request_id, te_attempt_id, semantic_digest, created_by_user_id "
            "FROM teaching_engine_generation_commands WHERE tenant_id=7 AND learning_item_id=214"
        )
        assert command is not None
        for _ in range(60):
            attempts = await engine.fetch(
                "SELECT request_id, id, tenant_id, request_digest, requested_by_actor_ref, "
                "learning_item_id, input_snapshot->'evaluationSpend' AS spend, status, error_code "
                "FROM teaching_package_generation_attempts"
            )
            assert len(attempts) == 1, len(attempts)
            attempt = dict(attempts[0])
            if attempt["status"] == "failed":
                break
            await asyncio.sleep(0.5)
        else:
            raise RuntimeError("The fixture did not reach its terminal no-key stop")
        assert command["te_request_id"] == reply["request_id"] == attempt["request_id"]
        assert command["te_attempt_id"] == reply["generation_attempt_id"] == attempt["id"]
        assert command["semantic_digest"] == attempt["request_digest"] == config["pins"]["requestDigest"]
        assert str(command["created_by_user_id"]) == attempt["requested_by_actor_ref"] == config["pins"]["actorRef"]
        assert attempt["tenant_id"] == "7" and attempt["learning_item_id"] == "214"
        assert attempt["error_code"] == "SUBJECT_ROUTE_UNAVAILABLE", attempt["error_code"]
        spend = json.loads(attempt["spend"])
        assert spend["reservedMicros"] == 0 and not spend["claims"], spend
        table_counts = {
            table: int(await engine.fetchval("SELECT count(*) FROM " + table))
            for table in ("generation_usage_events", "teaching_model_attempts", "meter_finalize_outbox")
        }
        assert not any(table_counts.values()), table_counts
        backend_counts = {
            table: int(await backend.fetchval("SELECT count(*) FROM " + table))
            for table in ("ai_jobs", "ai_usage_observations", "entitlement_usage_ledger")
        }
        assert not any(backend_counts.values()), backend_counts
        return {**attempt, "spend": spend, "ledgerTableRows": {**table_counts, **backend_counts}}
    finally:
        await engine.close()
        await backend.close()


def main():
    config = read_config(ROOT / "config.json")
    validate_config(config, probe=True)
    negative = negative_probes(config)
    token = (ROOT / "probe-token").read_text()
    status, body = send(BACKEND, ADMIN_INPUT, token, **{"Idempotency-Key": "ge1-free-source-stop"})
    print(json.dumps({"backend": {"status": status, "body": body}}), flush=True)
    assert status == 200, body
    proof = asyncio.run(read_proof(config, body["generation"]))
    summary = {"negative": negative, "backendStatus": status, "engineAttempt": proof}
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
