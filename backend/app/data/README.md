# よく使われるパスワードの一覧

`common_passwords.sha256` は、SecLists の `Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt`
（コミット 16f750cd4548d4508bab061f474cda9a63da00f6）のうち、15文字以上のものを、小文字・NFC にそろえて SHA-256 にした値の先頭16桁。
作り方：`uv run python -m tools.make_common_passwords <元の一覧>`。平文は置かない（漏れた値には人の名前などが含まれうるため）。

- 元：https://github.com/danielmiessler/SecLists
- 許諾：MIT License（下）。許諾文と著作権の表示を付けることが条件なので、著作権者の名前だけは、人の名前を書かない決まりの例外とする（2026-11-30 にオーナーが決めた）

```text
MIT License

Copyright (c) 2018 Daniel Miessler

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
