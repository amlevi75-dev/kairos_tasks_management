"""
Signs of life from the two Taskiq services.

The scheduler publishes kairos_heartbeat every minute and a worker runs it. The
scheduler is marked when the message leaves it, the worker when the job runs, so
each one is known by the work it does and not by a process merely existing.

taskiq_app.py imports this module, like every other module with Taskiq jobs.
"""
import asyncio
import logging
import socket

from taskiq import TaskiqMiddleware

import database  # noqa: F401  Loaded now: the taskiq command can't find Kairos modules later on. Also makes saved AD and mail settings apply here.
from taskiq_app import broker, db_session

log = logging.getLogger("kairos.heartbeat")
HEARTBEAT, PING = "kairos_heartbeat", "kairos_ping"


def _mark(service: str) -> None:
    with db_session() as db:
        if service == "scheduler":
            # While no worker is running, keep one waiting heartbeat, not one a minute.
            db.execute("DELETE FROM taskiq_messages WHERE task_name=%s AND status='pending'", (HEARTBEAT,))
        db.execute("INSERT INTO service_status (service, host, seen_at) VALUES (%s, %s, now()) "
                   "ON CONFLICT (service) DO UPDATE SET host = EXCLUDED.host, seen_at = EXCLUDED.seen_at",
                   (service, socket.gethostname()))
        db.commit()


def _forget_result(task_id: str) -> None:
    # Taskiq keeps every job's result for good. Nobody reads these.
    with db_session() as db:
        db.execute("DELETE FROM taskiq_results WHERE task_id=%s", (task_id,))
        db.commit()


class HeartbeatMiddleware(TaskiqMiddleware):
    async def pre_send(self, message):
        if message.task_name == HEARTBEAT:
            try:
                await asyncio.to_thread(_mark, "scheduler")
            except Exception as e:
                log.warning("could not record the scheduler heartbeat: %s", e)
        return message

    async def post_save(self, message, result):
        if message.task_name in (HEARTBEAT, PING):
            try:
                await asyncio.to_thread(_forget_result, message.task_id)
            except Exception as e:
                log.warning("could not remove a heartbeat result: %s", e)


broker.add_middlewares(HeartbeatMiddleware())


@broker.task(task_name=HEARTBEAT, schedule=[{"cron": "* * * * *"}])
async def heartbeat() -> None:
    await asyncio.to_thread(_mark, "worker")


@broker.task(task_name=PING)
async def ping() -> None:
    """Sent by "Check now": asks the worker directly, without the scheduler."""
    await asyncio.to_thread(_mark, "worker")
