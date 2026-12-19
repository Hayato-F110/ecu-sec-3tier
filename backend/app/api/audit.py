"""監査ログを読む（システム管理者だけ）。

番号の大きい順に100件ずつ返す。続きは、前のページの最後の番号を before_id に入れて読む。
並びは番号の順だけを正とする。
日時は操作を始めた時刻なので、番号と前後することがある。
番号は行を足した時点で決まり、確定はあとなので、先に小さい番号を取った操作が、読み始めたあとに
確定すると、その行は続きのページには出ない（上から読み直すと出る）。
読むだけで、書き換え・削除の API は作らない
（PostgreSQL では、API 用の DB ユーザーの権限でも拒む。app/db_roles.py。DynamoDB で、同じ番号の
記録の上書きを止めるのは、書くときの条件 attribute_not_exists だけで、権限では止められない。
残るリスク。infra/serverless/lambda.tf）。
返すのは、した人・action・target・IP・日時だけ。本文（コメント・理由）はもともと監査ログに入れない。
"""

from typing import Annotated

from fastapi import APIRouter, Query

from app.deps import Repo, SysAdminUser
from app.schemas import AuditLogActor, AuditLogOut, AuditLogPage

router = APIRouter(prefix="/api", tags=["audit"])

PAGE = 100
BIGINT_MAX = 2**63 - 1


@router.get("/audit-logs", response_model=AuditLogPage)
def list_audit_logs(
    _admin: SysAdminUser,
    repo: Repo,
    before_id: Annotated[int | None, Query(gt=0, le=BIGINT_MAX)] = None,
) -> AuditLogPage:
    # 1件多く読んで、続きがあるかを決める
    rows = repo.audit_logs_before(before_id=before_id, limit=PAGE + 1)
    page = rows[:PAGE]
    items = [
        AuditLogOut(
            id=log.id,
            created_at=log.created_at,
            user=None
            if user is None
            else AuditLogActor(
                id=user.id, email=user.email, company_name=company.name if company else None
            ),
            action=log.action,
            target=log.target,
            ip=None if log.ip is None else str(log.ip),
        )
        for log, user, company in page
    ]
    next_before_id = page[-1][0].id if len(rows) > PAGE else None
    return AuditLogPage(items=items, next_before_id=next_before_id)
