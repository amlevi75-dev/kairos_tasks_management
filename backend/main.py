from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from contextlib import asynccontextmanager
from pathlib import Path
import json, logging, sys, uvicorn

# Log to stderr, line-buffered. print() goes to block-buffered stdout, which
# under NSSM means messages can sit in a buffer and never reach the log file —
# that is why mail failures were invisible.
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    stream=sys.stderr,
    force=True,
)

import asyncio
import anyio

from database import init_db
from routes import auth, projects, tasks, users, fields, analytics, categories, sso, views
from task_templates.routes import router as task_templates_router
from project_actions.routes import router as project_actions_router
from automations.routes import router as automations_router
from integrations.routes import router as logbook_integrations_router
from integrations.routes import webhook_router as webhook_integrations_router
from integrations.inbound import router as inbound_webhooks_router
from dashboards.routes import router as dashboards_router
from campaigns.routes import router as campaigns_router, portfolio_router, admin_router as campaign_admin_router
from admin_system.routes import router as system_router
from ai.routes import router as ai_router, admin_router as ai_admin_router
from config import settings
import taskiq_app


class UTF8JSONResponse(JSONResponse):
    """Return JSON with real Unicode chars instead of \\uXXXX escapes."""
    def render(self, content) -> bytes:
        return json.dumps(
            content,
            ensure_ascii=False,
            allow_nan=False,
            indent=None,
            separators=(",", ":"),
        ).encode("utf-8")


class CompressResponses(GZipMiddleware):
    """Gzip everything except file downloads, which can be hundreds of MB and
    are mostly compressed formats already."""
    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].endswith("/download"):
            await self.app(scope, receive, send)
        else:
            await super().__call__(scope, receive, send)


class HashedAssets(StaticFiles):
    """Vite puts a content hash in every asset name, so a file never changes
    under the same URL and browsers can keep it."""
    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    init_db()
    # Every non-async route/dependency (most of this app) runs via
    # Starlette's run_in_threadpool, which shares ONE pool of threads across
    # the whole process — AnyIO's default is only 40. That was fine before
    # the board/list and task-detail views started polling in the
    # background (ProjectView.jsx / TaskModal.jsx), but each open tab now
    # holds threadpool slots more often, so raise the ceiling rather than
    # risk requests queuing behind a saturated pool.
    anyio.to_thread.current_default_thread_limiter().total_tokens = 100
    # NOTE: task templates / overdue alerts / automation rules used to be
    # scheduled here via APScheduler (in-process). That's now handled by
    # Taskiq instead — a separate `taskiq scheduler taskiq_app:scheduler`
    # process fires the periodic ticks, and a separate `taskiq worker
    # taskiq_app:broker` process executes them. Neither is started by this
    # app; see INSTALL docs for running them as their own services.
    #
    # This process (FastAPI) still touches the broker directly though — it
    # PUBLISHES tasks (dispatch_event.kiq(...) from the task_created /
    # task_status_changed route hooks), even though it never consumes any.
    # Publishing needs broker.startup() to have run, same as the worker/
    # scheduler CLIs do automatically for themselves — nothing did that for
    # this process until now. taskiq_app.main_loop records which event loop
    # that startup happened on, since a background thread spinning up its
    # own loop can't reuse this one's asyncpg connection pool.
    await taskiq_app.broker.startup()
    taskiq_app.main_loop = asyncio.get_running_loop()
    yield
    # Shutdown: release pooled Postgres connections cleanly rather than
    # letting the process exit out from under them.
    await taskiq_app.broker.shutdown()
    from database import _pool
    _pool.closeall()


app = FastAPI(
    title=settings.APP_NAME,
    version="1.0.0",
    default_response_class=UTF8JSONResponse,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.add_middleware(CompressResponses, minimum_size=1024, compresslevel=5)

app.include_router(auth.router,              prefix="/api/auth",     tags=["auth"])
app.include_router(sso.router,               prefix="/api/auth",     tags=["sso"])
app.include_router(views.router,             prefix="/api/projects", tags=["views"])
app.include_router(projects.router,          prefix="/api/projects", tags=["projects"])
app.include_router(tasks.router,             prefix="/api/tasks",    tags=["tasks"])
app.include_router(users.router,             prefix="/api/users",    tags=["users"])
app.include_router(fields.router,            prefix="/api/projects", tags=["fields"])
app.include_router(analytics.router,         prefix="/api/projects", tags=["analytics"])
app.include_router(categories.router,        prefix="/api/projects", tags=["categories"])
app.include_router(task_templates_router,    prefix="/api",          tags=["task-templates"])
app.include_router(project_actions_router,   prefix="/api",          tags=["project-actions"])
app.include_router(automations_router,       prefix="/api",          tags=["automations"])
app.include_router(logbook_integrations_router, prefix="/api",       tags=["logbook-integrations"])
app.include_router(webhook_integrations_router, prefix="/api",       tags=["webhook-integrations"])
app.include_router(inbound_webhooks_router,  prefix="/api",          tags=["inbound-webhooks"])
app.include_router(dashboards_router,        prefix="/api",          tags=["dashboards"])
app.include_router(campaigns_router,         prefix="/api",          tags=["campaigns"])
app.include_router(portfolio_router,         prefix="/api",          tags=["portfolio"])
app.include_router(campaign_admin_router,    prefix="/api",          tags=["campaign-settings"])
app.include_router(system_router,            prefix="/api",          tags=["system"])
app.include_router(ai_router,                prefix="/api",          tags=["ai"])
app.include_router(ai_admin_router,          prefix="/api",          tags=["ai"])


# ── Public endpoints (no auth) ─────────────────────────────────────────────────
@app.get("/api/branding")
def get_branding():
    return {
        "app_name":      settings.APP_NAME,
        "logo_letter":   settings.LOGO_LETTER,
        "primary_color": settings.PRIMARY_COLOR,
        "logo_svg":      getattr(settings, "LOGO_SVG", None),
    }

@app.get("/api/health")
def health():
    return {"status": "ok", "app": settings.APP_NAME}


# ── Serve React frontend ───────────────────────────────────────────────────────
STATIC_DIR = Path(__file__).parent / "static"

if STATIC_DIR.exists():
    assets_dir = STATIC_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", HashedAssets(directory=assets_dir), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        # Serve logo SVG directly if requested. The path comes from the client:
        # "../config.yaml" or "/etc/passwd" must never leave the static folder.
        try:
            requested = (STATIC_DIR / full_path).resolve()
            if requested.is_relative_to(STATIC_DIR.resolve()) and requested.is_file():
                return FileResponse(str(requested))
        except (OSError, ValueError):   # name too long, null byte
            pass
        return FileResponse(str(STATIC_DIR / "index.html"))
else:
    @app.get("/")
    def no_frontend():
        return {"detail": "Frontend not built yet. Run: cd frontend && npm run build"}


if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8001, reload=True)
