# taskiq_smoke_test.py
import asyncio
import sys
from pathlib import Path
from urllib.parse import quote

from taskiq_pg.asyncpg import AsyncpgBroker, AsyncpgResultBackend

# The connection settings come from backend/config.yaml, like the app's own.
sys.path.insert(0, str(Path(__file__).resolve().parent / "backend"))
from config import settings  # noqa: E402

# Quoted, so a password may contain characters such as @ or /.
dsn = (
    f"postgresql://{quote(str(settings.DB_USER), safe='')}:{quote(str(settings.DB_PASSWORD), safe='')}"
    f"@{settings.DB_HOST}:{settings.DB_PORT}/{settings.DB_NAME}"
)

result_backend = AsyncpgResultBackend(dsn=dsn)
broker = AsyncpgBroker(dsn=dsn).with_result_backend(result_backend)

@broker.task
async def ping(name: str) -> str:
    return f"pong, {name}"

async def main():
    await broker.startup()
    task = await ping.kiq("amit")
    result = await task.wait_result(timeout=10)
    print("Result:", result.return_value)
    await broker.shutdown()

if __name__ == "__main__":
    asyncio.run(main())
