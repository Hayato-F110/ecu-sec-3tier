"""ログインの止めを、メールアドレスで解く（SC3-92 の最後の手段）。

システム管理者が止められ、ほかに解ける管理者がいないときに、サーバーの中で流す：
  docker compose run --rm migrate python -m app.unlock_login <メールアドレス>

DB の持ち主の接続で動く（API からは呼べない）。PostgreSQL だけ。
監査ログに残るが、した人の欄は空（API を通らないので、だれが流したかは分からない）。
"""

import argparse

from sqlalchemy.orm import Session

from app.db import make_engine
from app.repository import SqlRepository


def main() -> None:
    parser = argparse.ArgumentParser(description="ログインの止めを解く")
    parser.add_argument("email", help="止まっている利用者のメールアドレス")
    email = parser.parse_args().email

    engine = make_engine()
    with Session(engine) as session:
        repo = SqlRepository(session)
        user = repo.user_by_email(email)
        if user is None:
            raise SystemExit("そのメールアドレスの利用者はいません")
        target = f"user:{user.id}"
        repo.unlock_login(user.id)
        repo.add_audit_log(user_id=None, action="login_unlocked", target=target, ip=None)
        repo.commit()
    print(f"{target} のログインの止めを解いた")
    engine.dispose()


if __name__ == "__main__":
    main()
