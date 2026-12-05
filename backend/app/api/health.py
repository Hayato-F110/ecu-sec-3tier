"""死活確認（SC3-19）。ALB（AWS のロードバランサー）が、後ろの API が生きているかを確かめる先。

ログインなしで呼べる。DB に触らない（DB の一時的な不調で、ALB に API を外させない）。
会社のデータを返さないので、他社 404 の対象外（tests/test_health.py）。
"""

from fastapi import APIRouter

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
