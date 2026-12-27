const test = require('node:test')
const assert = require('node:assert/strict')
const W = require('../js/wealth-engine.js')
const day = '2027-01-04'
const mark = W.observation(day,1200.56,800.22,true)
const prior = W.observation('2026-12-29',1000.13,800.22,false)

test('one observation per day, sorted, ignores invalid data and future dates',()=>{
  const rows = W.history([mark,prior,{kind:'balance'},W.observation('2027-03-01',10,0),{...mark,day:'2027-01-03'}],day,W.observation(day,600,800.22))
  assert.deepEqual(rows.map(r=>r.net),[199.91,-200.22])
  assert.equal(W.previousMonth(rows,day).day,prior.day)
  assert.equal(W.previousMonth(rows,'2027-04-01'),undefined)
  assert.equal(W.observation('2026-02-29',0,0),null)
  assert.equal(W.observation(day,NaN,0),null)
  assert.equal(W.observation(day,0,-1),null)
  assert.equal(W.same({...mark,updatedAt:9},mark),true)
  assert.equal(W.same({...mark,estimated:false},mark),false)
})
test('net worth leaves gaps, only observed dates are valued',()=>{
  const h=W.history([prior,mark],day)
  assert.deepEqual(W.series(h,'net',day).map(p=>p.y),[199.91,null,400.34])
  assert.deepEqual(W.series(h,'assets',day,5).map(p=>p.y),[1200.56])
  assert.equal(W.series(h,'principal',day,30)[2].estimated,false)
  assert.equal(W.series(h,'net',day,30)[2].estimated,true)
})
test('calendar windows include today and separate overdue principal from scheduled payments',()=>{
  const e=(date,amount,paid=false)=>({date,amount,paid,kind:'maturity'})
  const events=[e('2027-02-03',20),e(day,5.01),e(day,10.02),e('2027-01-08',1),e('2027-02-02',50),e(day,10,true),e('2026-12-20',100),e('2027-04-04',500)]
  const plan=W.upcoming(events,day,30)
  assert.equal(plan.amount,66.03)
  assert.equal(plan.overdue,100)
  assert.equal(plan.more,1)
  assert.deepEqual(plan.days.map(d=>d.amount),[15.03,50])
  assert.equal(W.upcoming(events,day,90).amount,86.03)
})
test('account and holding breakdowns are exclusive, mixed accounts are not attributed to one category',()=>{
  const args=[[{name:'a',assumed:80},{name:'b',assumed:20}],[{exchange:'a',assetType:'基金'},{exchange:'a',assetType:'黄金'}],[{label:'美股',value:55}]]
  assert.deepEqual(W.allocation(...args,false).map(r=>[r.label,r.pct]),[['混合账户',80],['未分类',20]])
  assert.deepEqual(W.allocation(...args,true),[{label:'美股',value:55,pct:100}])
  assert.deepEqual(W.allocation([],[],[],false),[])
})
test('flow windows include the first deposit, anchor earlier totals and preserve cents',()=>{
  const rows=[{day:'2026-12-30',cumIn:100.02,cumOut:8},{day:'2027-01-03',cumIn:110.03,cumOut:8.05}]
  assert.equal(W.flowWindow(rows,day,10).in,110.03)
  const short=W.flowWindow(rows,day,3)
  assert.equal(short.in,10.01)
  assert.equal(short.out,0.05)
  assert.equal(short.points[0].day,'2027-01-02')
  const quiet=W.flowWindow(rows,'2027-08-01',30)
  assert.equal(quiet.in,0)
  assert.deepEqual(quiet.points.map(p=>p.cumIn),[110.03,110.03])
  assert.deepEqual(W.flowWindow(rows,day,null).points,rows)
})
