"""Same fixture room for every lookup: C, A, B, with non-quote chatter."""
import json
from test_line_reply import tree,node


def move(row,dy):
    b = row['boundsInScreen']
    b['top']+=dy
    b['bottom']+=dy
    for child in row['children']:
        move(child,dy)
    return row


def install(src,mode):
    ids={'C':'1234567892','A':'1234567890','B':'1234567891'}
    order={'CAB':'CAB','CA':'CA','B':'B','CABB':'CABB'}[mode]
    code=src.scope['reference']
    taps=[]
    send=src.send

    def edit(ui,count):
        if count>2:
            return
        rows=ui['a11y_tree']['children'][1]['children']
        rows.clear()
        for index,label in enumerate(order):
            sample=tree('預約識別碼：'+ids[label],'已幫你訂好',True)
            row=sample['a11y_tree']['children'][1]['children'][0]
            rows.append(move(row,index*213-120))
            if index<3:
                y=index*213+281
                rows.append(node('chat_ui_message_text',[20,y,420,y+29],'已幫你訂好' if index==0 else '其他聊天'))
        # No need to copy any neighbouring private UI text to the image.
        # src.capture supplies only the target synthetic crop in this test.

    def mock(client,request,*args,**kwargs):
        if request.url.path.endswith('/tap'):
            data=json.loads(request.content)
            index=next((i for i in range(len(order)) if 115+i*213<=data['y']<195+i*213),None)
            assert index is not None and 37<=data['x']<555 and ids[order[index]]==code
            taps.append(order[index])
        return send(client,request,*args,**kwargs)

    src.send=mock
    src.edit=edit
    return taps
