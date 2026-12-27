import json,pathlib
d=pathlib.Path(__file__).resolve().parent
cases=json.loads(next(x for x in (d/'edge500r1.log').read_text().splitlines() if 'Edge stream final only' in x).split('final only ')[1])
assert set(cases)=={'plus15','plus6','ordinary','same4'}
for theme in ['light','dark']:
 for case,expected in cases.items():
  slot=json.loads((d/'browser'/f'{theme}-{case}-slot.json').read_text())
  assert slot.get('ownerRewardPreview')==expected and slot['hasFriendId'] is False
  ui=json.loads((d/'browser'/f'{theme}-{case}.json').read_text())
  assert ui['documentWidth']==320 and ui['window']==[320,740]
  if case=='same4':
   assert ui['summary'].count('每人 +4 分鐘')==2 and '+8' not in ui['summary'] and '階級' not in ui['summary']
  elif case=='ordinary':assert not ui['summary']
  else:assert '+'+case[4:]+' 分鐘' in ui['summary']
  print('PASS',theme,case,'PG17→Edge vs browser data',slot['durations'])
 for name in ['same4','companion','merchant']:
  info=json.loads((d/'browser'/f'{theme}-{name}-final.json').read_text())
  assert not info['writes'] and not info['errors'] and not info['blockedOrigins']
print('PASS browser data 8/8. 6/6 flows no write or exception')
