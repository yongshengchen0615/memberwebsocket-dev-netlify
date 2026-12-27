"""Build a self-contained human review of selected, synthetic-only evidence."""
import json, base64, html
from pathlib import Path
from hashlib import sha256
import sys
root=Path(__file__).with_name('recorded')
panels=Path(sys.argv[1])/'panels'
def read(name):
    return json.loads((root/name).read_text())
results={c['id']:c for c in read('results.json')['cases']}
examples=[
 ('H01','正確跳轉','綠框內的引用和跳轉後的白框顯示相同 10 碼。這一筆只能列為影像候選。'),
 ('D11','跳到了隔壁一筆','橘框內的識別碼與左圖點擊的引用不同。畫面中其他地方即使有相同碼也拒絕。'),
 ('D21','出現「成功」仍須拒絕','完整回覆為「尚未預約成功」。不能只取句尾的「預約成功」。'),
 ('M04','取消優先','第 4 筆雖有明確回覆，但已不在待確認清單，維持取消。同組的第 1、5 筆可分別成為候選。'),
 ('M06','同畫面 10 筆','模擬依序點選第 8、5、2 筆。此例顯示第一個落點，其他位置的「收到」不算成功。'),
 ('V04','縮放後漏接','這筆原應辨識成功。圖像縮至 91% 再還原後，字形無法精確核對，因此留待確認。'),
 ('V05','縮放後漏接','更換目標位置後仍無法核對。不以近似字形補碼。'),
 ('V06','縮放後漏接','第三筆縮放案例也被拒絕。需取得同一次操作的原始像素，並另驗其可信來源。')]
groups=dict(D='dev',M='mixed',H='blind',V='variant')
body=[]
for index,(cid,title,desc) in enumerate(examples):
    group=groups[cid[0]]
    trace=next(c for c in read(group+'.raw.json') if c['id']==cid)['trace']
    info=next(c for c in read(group+'.boxes.json') if c['id']==cid)
    selection=next(r for r in info['checks'] if r['target'] and r['side']==0)
    mark=['候選','正確拒絕','漏接'][['correct','correct_reject','miss'].index(results[cid]['grade'])]
    imgs=[]
    for side in (0,1):
        name=f'{cid}-{2*side}.png'
        file=(panels/name).read_bytes()
        if sha256(file).hexdigest()!=read(group+'.images.json')[name]:
            raise ValueError('panel not in the recorded set')
        data=base64.b64encode(file).decode()
        target=next((r for r in trace if r['side']==side and r['target']),{})
        label=['引用預約回覆','原預約資料'][side]
        width,height=(int.from_bytes(file[i:i+4],'big') for i in [16,20])
        x,y,w,h=selection['box']
        code=html.escape(target.get('reference','未讀出'))
        ring='' if side else f'<span style="top:{y*100/height}%;left:{x*100/width}%;width:{w*100/width}%;height:{h*100/height}%"></span>'
        imgs.append(f'<figure><figcaption>{label}<code>{code}</code></figcaption><div class="pic"><img width="{width}" height="{height}" alt="{label} {cid}" src="data:image/png;base64,{data}">{ring}</div></figure>')
    body.append(f"""<details {'open' if index==0 else ''}><summary><small>{cid}</small>{title}<b class="{results[cid]['grade']}">{mark}</b></summary>
    <div class="inner"><p>{desc}</p><div class="pair">{''.join(imgs)}</div></div></details>""")
page="""<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>LINE 預約回覆辨識｜合成雙圖查核</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f4f6f8;color:#1b3142;font:16px/1.7 system-ui,sans-serif}
main{max-width:1024px;margin:auto;padding:36px 24px 48px}h1{font-size:clamp(23px,4vw,33px);margin:4px 0 10px;line-height:1.4}
header{color:#207068;font-weight:700;font-size:14px;letter-spacing:.08em}p{margin:0 0 16px}strong{color:#995011}
section{display:grid;grid-template-columns:repeat(4,1fr);background:#123249;color:#eef8ff;border-radius:14px;padding:18px 0;margin:22px 0}
section div{padding:0 20px;border-left:1px solid #426178}section div:first-child{border:0}em{display:block;font:bold 31px/1.3 system-ui;color:#fff}
h2{font-size:21px;margin:26px 0 2px}.note,footer{color:#496276;font-size:14px}
details{background:white;border:1px solid #dae2e8;border-radius:12px;margin:10px 0;overflow:hidden}
summary{cursor:pointer;color:#1b3142;padding:14px 20px;font-weight:650}summary:hover{background:#f0f8f6}
small{font:600 14px monospace;color:#577083;margin:0 14px 0 6px}b{float:right;font-size:14px}
.correct{color:#0a7062}.correct_reject{color:#355c87}.miss{color:#a45210}.inner{padding:0 20px 20px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:18px}figure{margin:0;min-width:0}figcaption{display:flex;justify-content:space-between;align-items:center;font-weight:650;margin-bottom:8px}
code{font:600 15px ui-monospace,monospace;color:#2a594f}img{width:100%;height:auto;display:block;border-radius:8px}.pic{position:relative}.pic span{position:absolute;outline:3px solid #1851ac;outline-offset:2px;border-radius:8px}
footer{margin-top:24px}summary:focus-visible{outline:3px solid #1851ac;outline-offset:-4px}
@media(max-width:660px){main{padding:22px 14px}section{grid-template-columns:1fr 1fr;gap:14px 0}section div:nth-child(3){border:0}
.pair{grid-template-columns:1fr}summary{padding:14px 10px;font-size:14px}small{margin:0 8px 0 0}.inner{padding:0 12px 12px}b{font-size:13px}}
</style></head><body><main>
<header>研究紀錄　/　#952　/　合成資料</header><h1>LINE 預約回覆辨識</h1>
<p>從引用回覆找到跳轉後的原預約，核對兩張圖的完整 10 碼。<strong>尚未取得真實 LINE 原送件證明，自動確認與通知維持關閉。</strong></p>
<section><div><em>38</em>正確候選</div><div><em>51</em>正確拒絕</div><div><em>3</em>漏接</div><div><em>0</em>誤配</div></section>
<p>共 92 次合成判讀。其中 24 組事前保留的盲測為 12 筆候選與 12 筆正確拒絕。三筆漏接都出現在另測的縮放圖。這些結果僅適用於本次合成版面與指定字型。</p>
<p>每筆候選另做 26 項模擬來源與防重檢查，988 項皆拒絕不合法提案。未啟動手機、未變更真實預約或傳送訊息。</p>
<p>另以隔離資料庫模擬三筆漏接。管理員處理前沒有確認通知，手動確認後每筆各入列一次。自動重讀與重複確認都未新增通知。另測取消後沒有確認通知。</p>
<h2>雙圖查核</h2><p class="note">點選各列展開。藍框標示模擬點擊的引用，橘框標示模擬跳轉落點。灰條取代預約細節。窄螢幕上下排列。</p>
"""+''.join(body)+"""<footer>判讀版 62c309e　·　來源契約 09fbc566　·　第一輪的 8 組選例<br>使用 OpenCV 比對完整字形，PaddleOCR 讀中文標題和回覆。合成畫面、模擬點擊、模擬亮框和已知送件清單均由測試程式提供。</footer></main></body></html>"""
with Path(sys.argv[2]).open('x',encoding='utf-8') as out:
    out.write(page)
