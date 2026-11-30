"""よく使われるパスワードの一覧から、アプリが使うハッシュの一覧を作る（手で1回だけ動かす）。

使い方：uv run python -m tools.make_common_passwords <元の一覧のファイル>
元の一覧と許諾は app/data/README.md。
平文は置かない：漏れたパスワードには、人の名前やメールアドレスが含まれうるため。
"""

import sys
from pathlib import Path

from app.password_policy import COMMON_FILE, digest_of, folded
from app.security import MAX_PASSWORD_BYTES

MIN_LENGTH = 15  # これより短いものは、長さで断るので要らない


def main(source: Path) -> int:
    digests = set()
    for line in source.read_text(encoding="utf-8", errors="strict").split("\n"):
        word = line.rstrip("\r")
        if len(folded(word)) >= MIN_LENGTH and len(word.encode("utf-8")) <= MAX_PASSWORD_BYTES:
            digests.add(digest_of(word))
    COMMON_FILE.parent.mkdir(exist_ok=True)
    COMMON_FILE.write_text("\n".join(sorted(digests)) + "\n", encoding="ascii", newline="\n")
    return len(digests)


if __name__ == "__main__":
    print(main(Path(sys.argv[1])))
