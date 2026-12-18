# taskiq_smoke_test.py
import asyncio
from taskiq_pg.asyncpg import AsyncpgBroker, AsyncpgResultBackend

dsn = "postgresql://kairos:kairos@localhost:5432/kairos"  # your real Kairos DB creds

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
