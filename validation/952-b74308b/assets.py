"""Changed browser sources only. No build, no credentials or product connection."""
import subprocess as sp
from pathlib import Path
import gzip
base='ab313b1fc15ed9144e4bc1502621e8e4cb457f16'
ref='b74308b154eb8789979682e227c6ad6f6f529b4f'
def git(*args):
    return sp.check_output(['git',*args])
assert git('rev-parse','HEAD').decode().strip()==ref
paths=git('diff','--name-only',base,ref,'--','MemberWebsocket-dev/admin','MemberWebsocket-dev/platform').decode().splitlines()
print('## 前端異動檔案大小\n')
print(f'基準 `{base}`，候選 `{ref}`。取 git 原始內容，逐檔以 gzip 等級 9 壓縮後相加，單位 bytes。僅比較有變動的檔案，與實際瀏覽器快取或 HTTP 傳輸量不同。\n')
print('| 路徑 | 原始 | 候選 | 原始 gzip | 候選 gzip |\n|---|---:|---:|---:|---:|')
totals=[0]*4
for path in paths:
    pair=[git('show',sha+':'+path) if git('ls-tree',sha,'--',path) else b'' for sha in (base,ref)]
    row=[len(v) for v in pair]+[len(gzip.compress(v,compresslevel=9,mtime=0)) if v else 0 for v in pair]
    totals=[a+b for a,b in zip(totals,row)]
    print('|',path.split('/',1)[-1],'|',' | '.join(map(str,row)),'|')
print('| 合計 |',' | '.join(map(str,totals)),'|')
print(f'\n八個檔案合計增量為 {totals[1]-totals[0]:,} bytes，逐檔 gzip 增量為 {totals[3]-totals[2]:,} bytes。')
