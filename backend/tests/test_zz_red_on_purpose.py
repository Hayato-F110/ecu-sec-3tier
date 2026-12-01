"""わざと落とす（CI が赤になることの確かめ。次のコミットで戻す）"""

import os


def test_red_on_purpose() -> None:
    assert os.environ["POSTGRES_PASSWORD"] == "x"
