"""
Inbound webhook — lets other systems (TicketMaster) open tasks.

    POST /api/webhooks/tickets
    Authorization: Bearer <token>

Each calling system has its own token in config.yaml's `webhooks.sources`
and acts as the ordinary Kairos user named there, so project membership
decides where it may create tasks. With no sources configured the endpoint
refuses everything. See "Receiving tickets from TicketMaster" in README.md.
"""

import logging
import secrets
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel

from auth_helper import get_service_user
from config import settings
from database import get_db
from database import _ConnWrapper as DbConn
from routes.tasks import TaskPush, push_task

log = logging.getLogger("kairos.webhooks")

router = APIRouter(prefix="/webhooks", tags=["inbound-webhooks"])

MIN_TOKEN_LENGTH = 32


class WebhookTicket(BaseModel):
    title:        str
    project_name: str
    description:  Optional[str] = None
    priority:     Optional[str] = None   # TicketMaster may send null; treated as medium


def require_source(authorization: str | None = Header(default=None)) -> dict:
    scheme, _, token = (authorization or "").partition(" ")
    token = token.strip()
    if scheme.lower() == "bearer" and token:
        for source in settings.WEBHOOK_SOURCES:
            expected = str(source.get("token") or "")
            # Short tokens are ignored, so a blank or placeholder value in
            # config.yaml never opens the endpoint. Compared as bytes because
            # compare_digest rejects non-ASCII strings.
            if len(expected) >= MIN_TOKEN_LENGTH and secrets.compare_digest(
                token.encode(), expected.encode()
            ):
                return source
    log.warning("inbound webhook rejected: missing or invalid token")
    raise HTTPException(status_code=401, detail="Invalid or missing webhook token")


@router.post("/tickets", status_code=201)
def receive_ticket(body: WebhookTicket, source: dict = Depends(require_source), db: DbConn = Depends(get_db)):
    name = source.get("name") or "webhook"
    user = get_service_user(db, source.get("username"))
    if not user:
        log.error("inbound webhook: source '%s' has no active Kairos user '%s'", name, source.get("username"))
        raise HTTPException(status_code=503, detail="This webhook source's Kairos user is not configured correctly")
    if not body.title.strip():
        raise HTTPException(status_code=400, detail="title must not be empty")
    task = push_task(
        TaskPush(
            project_name=body.project_name,
            task_name=body.title,
            priority=body.priority or "medium",
            description=body.description,
        ),
        user=user, db=db,
    )
    log.info("inbound webhook: '%s' created task %s in project %s", name, task["id"], task["project_id"])
    return {"id": task["id"], "project_id": task["project_id"]}
