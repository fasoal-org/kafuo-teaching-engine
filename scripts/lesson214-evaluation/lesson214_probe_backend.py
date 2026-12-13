"""Local-only synthetic input for the Lesson 214 admission probe."""

import asyncio
from hashlib import sha256
import json
import os
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from launcher import read_config, validate_config

from app.modules.auth.infrastructure.security.jwt_service import JwtService
from app.modules.curriculums_management.domain.learning_item import LearningItemType
from app.modules.teaching_engine.application import build_generation_request as builder
from app.modules.teaching_engine.application.send_generation_request import R2PresignPort
from app.modules.teaching_engine.domain.contracts import (
    TeachingEngineContentResource,
    TeachingEngineFlowEntry,
    TeachingEngineGenerationRequest,
    TeachingEngineLearningObjective,
    canonical_request_digest,
)

ROOT = Path(__file__).parent
TENANT = 7
ITEM = 214
PDF_PATH = "/_fixture/lesson214/source.pdf"
PDF_URL = "http://127.0.0.1:47131" + PDF_PATH
INPUT_OBJECT = "lesson214-admission-test-only.pdf"
SWITCHES = {
    "enableTTS": True,
    "enableWebSearch": False,
    "enableImageGeneration": False,
    "enableVideoGeneration": False,
    "agentMode": "default",
}
ADMIN_INPUT = {
    "enable_tts": True,
    "enable_web_search": False,
    "enable_image_generation": False,
    "enable_video_generation": False,
    "agent_mode": "default",
    "teaching_mode": "whiteboard",
}


def snapshot(actor, generation):
    pdf = (ROOT / INPUT_OBJECT).read_bytes()
    facts = builder.ResolvedResourceFacts(
        content_source_id=1,
        storage_key=INPUT_OBJECT,
        file_size_bytes=len(pdf),
        checksum_sha256=sha256(pdf).hexdigest(),
        source_name=INPUT_OBJECT,
        mime_type="application/pdf",
    )
    objective = TeachingEngineLearningObjective(
        objectiveRef="1", statement="أن يجمع الطالب عددين صغيرين."
    )
    model = builder.resolve_teaching_model_flow(key="g5", version="g5.v16")
    flow = builder.expand_teaching_model_flow(
        model.flow,
        [SimpleNamespace(objective_ref=objective.objectiveRef, statement=objective.statement)],
    )
    flow = builder.project_g5_v16_subject_addendum(flow, "MATH")
    flow = builder.project_subject_teaching_skill(flow, "MATH", teaching_model_version="g5.v16")
    request = TeachingEngineGenerationRequest(
        requestId="fixture-admission",
        tenantId=str(TENANT),
        actorRef=str(actor),
        learningItem={
            "type": "lesson",
            "id": str(ITEM),
            "title": "جمع عددين",
            "language": "ar",
            "unit": {"id": "1", "title": "الحساب"},
            "curriculum": {"id": "1", "name": "منهج اختباري"},
            "curriculumVersion": {"id": "1", "versionLabel": "probe"},
            "subjectOffering": {"id": "1", "name": "الرياضيات", "code": "MATH"},
        },
        learningObjectives=(objective,),
        teachingModelKey="g5",
        teachingModelVersion="g5.v16",
        flow=tuple(
            TeachingEngineFlowEntry(
                stage=entry.stage,
                instructions=entry.instructions,
                skill_policy=entry.skill_policy,
                scene_policy=entry.scene_policy,
            )
            for entry in flow
        ),
        contentResource=TeachingEngineContentResource(
            id="1",
            url=PDF_URL,
            fileName=INPUT_OBJECT,
            fileSizeBytes=facts.file_size_bytes,
            checksumSha256=facts.checksum_sha256,
        ),
        generation=generation,
        teaching_skills_contract=builder.resolve_teaching_skills_contract(
            governance_enabled=True, flow_entries=flow
        ),
        teaching_mode="whiteboard",
    )
    return builder.SemanticRequestSnapshot(
        request=request,
        semantic_digest=canonical_request_digest(request),
        resource_facts=facts,
        item_type=LearningItemType.LESSON,
        learning_item_id=ITEM,
    )


async def fixture_source(self, *, tenant_id, learning_item_id, actor_user_id,
                         generation_switches, version_id, teaching_mode):
    if (tenant_id, learning_item_id, version_id, teaching_mode) != (TENANT, ITEM, None, "whiteboard"):
        raise ValueError("Unexpected fixture scope")
    return snapshot(actor_user_id, builder._generation_with_defaults(generation_switches))


async def fixture_presign(self, key, *, expires_in):
    if key != INPUT_OBJECT or expires_in <= 0:
        raise ValueError("Unexpected fixture content source")
    return PDF_URL


async def seed():
    from tests.support.learning_item_list_seed import insert

    config_path = ROOT / "config.json"
    config = read_config(config_path)
    config["pins"] = {
        "actorRef": "1", "requestDigest": "0" * 64, "limitMicros": 1, "requestBoundsMicros": {},
    }
    validate_config(config, probe=True)
    db = create_async_engine(config["backendDatabaseUrl"], hide_parameters=True)
    async with db.begin() as conn:
        if await conn.scalar(text("SELECT current_database()")) != "zakrly_wave3_lesson214":
            raise RuntimeError("Wrong database for synthetic fixture")
        actor = await conn.scalar(text(
            "SELECT id FROM users WHERE full_name = 'Lesson 214 Synthetic Superadmin'"
        ))
        if actor is None:
            await insert(conn, "tenants", id=TENANT, name_en="isolated Lesson 214")
            actor = await insert(
                conn, "users", full_name="Lesson 214 Synthetic Superadmin", locale="ar",
                role="superadmin", status="active", user_type="system", tenant_id=None,
            )
    await db.dispose()
    fixture = snapshot(actor, SWITCHES)
    config["pins"] = {
        "actorRef": str(actor),
        "requestDigest": fixture.semantic_digest,
        "limitMicros": 1,
        "requestBoundsMicros": {},
    }
    config_path.write_text(json.dumps(config))
    token = JwtService(config["jwtSecret"], expire_minutes=15).create_access_token(
        actor, None, str(uuid4()), "superadmin"
    )
    (ROOT / "probe-token").write_text(token)
    print(json.dumps(config["pins"]))


def create_fixture_app():
    from starlette.responses import Response
    from app.main import app

    if (
        os.environ.get("WAVE3_LESSON214_EVALUATION") is not None
        or not os.environ.get("DATABASE_URL", "").endswith("/zakrly_wave3_lesson214")
    ):
        raise RuntimeError("Probe fixture only runs with the isolated Backend")
    builder.BuildTeachingEngineGenerationRequestUseCase.execute = fixture_source
    R2PresignPort.presigned_get_url = fixture_presign

    @app.get(PDF_PATH)
    async def fixture_source_fetch():
        # The positive probe must terminate at source fetch. This protects the
        # admission-only check from reaching voice- or model-dependent work.
        return Response(status_code=404)

    return app


if __name__ == "__main__":
    os.umask(0o077)
    asyncio.run(seed())
elif os.environ.get("DATABASE_URL"):
    app = create_fixture_app()
