const test = require('node:test')
const assert = require('node:assert/strict')
const F = require('../js/finance-engine')
const Debt = require('../js/debt-engine')
const today='2026-12-27'
const plan={monthFloor:1000,monthGoal:2000}
const loan={id:'demo',kind:'loan',name:'A',principal:15000,repayType:'interest_monthly',annualRate:.03,interestDay:10,startDate:'2026-06-01',maturityDate:'2027-01-30',reserve:4200,
  repayments:[{date:'2026-11-24',principal:4000,interest:2.5},{date:'2026-12-20',principal:1000,interest:1.5}]}
const loans=Debt.loanViews([loan],{today})
test('remaining interest includes final stub even after last coupon',()=>{
  const v=Debt.loanView(loan,{today:'2027-01-11'})
  assert.equal(v.remainingInterest,16.67)
  assert.equal(v.totalOwed,10016.67)
  assert.equal(loans[0].remainingInterest,42.5)
})
test('reserve applies only to its own maturity and counts a same-day coupon once',()=>{
  const other={...loan,id:'b',maturityDate:'2027-01-10',reserve:20000}
  const items=F.timeline([...loans,Debt.loanView(other,{today}),{closed:true}])
  assert.deepEqual(items.map(x=>x.id),['b','demo'])
  assert.deepEqual(items.map(x=>x.due),[10025.83,10016.67])
  assert.deepEqual(items.map(x=>x.gap),[0,5816.67])
  assert.equal(items[1].repaidPrincipal,5000)
})
test('bullet loan only has one final payment',()=>{
  const b=Debt.loanView({...loan,repayType:'bullet',repayments:[]},{today})
  assert.equal(b.events.length,1)
  assert.equal(F.timeline([b])[0].due,b.totalOwed)
})
test('progress excludes interest and future payments, includes settled loans',()=>{
  const bars=F.goals([...loans,{closed:true,principal:1200,repayments:[{date:'2025-12-10',principal:1200},{date:'2027-01-30',principal:800}]}],plan,today)
  assert.deepEqual(bars.map(x=>x.paid),[1000,5000,6200])
  assert.deepEqual(bars.map(x=>x.goal),[2000,24000,16200])
  assert.equal(bars[0].minimum,0)
  assert.equal(bars[0].left,1000)
  assert.equal(F.goals(loans,{monthFloor:0,monthGoal:0},today)[0].goal,0)
})
const point=(day,assets,principal)=>({day,assets,principal})
const history=[point('2026-11-30',10000,11000),point('2026-12-02',10500,11000),point(today,11800,10000)]
const entries=[{type:'入金',amount:1000,date:'2026-12-01'},{type:'出金',amount:200.50,date:'2026-12-07'},{type:'互转',amount:500,date:today},{type:'入金',amount:9000,date:'2026-12-30'}]
const data={today,key:'2026-12',plan,loans,includeDebt:true,history,entries,amountCNY:e=>e.amount}
test('month report separates investment P/L, cash flows and principal changes',()=>{
  const r=F.report(data)
  assert.equal(r.profit,1000.5)
  assert.equal(r.net,799.5)
  assert.equal(r.paid,1000)
  assert.equal(r.interest,1.5)
  assert.equal(r.reduction,1000)
  assert.equal(r.change,2800)
  assert.equal(r.partial,false)
  assert.equal(r.target.left,1000)
})
test('a partial year only compares dated snapshots, with full-year flows separate',()=>{
  const r=F.report({...data,key:'2026',history:history.slice(1)})
  assert.equal(r.partial,true)
  assert.equal(r.from,'2026-12-02')
  assert.equal(r.profit,1500.5)
  assert.equal(r.invested,1000)
  assert.equal(r.paid,5000)
  assert.equal(r.target.left,19000)
})
test('no backfilling, no debt when disabled, correct leap year boundary',()=>{
  const r=F.report({...data,history:[]})
  assert.equal(r.profit,null)
  assert.equal(r.change,null)
  assert.equal(r.closing,null)
  assert.equal(r.paid,1000)
  assert.equal(F.report({...data,key:'2024-02'}).end,'2024-02-29')
  const a=F.report({...data,includeDebt:false})
  assert.equal(a.closing,11800)
  assert.equal(a.reduction,null)
  assert.equal(a.interest,0)
  assert.equal(a.change,1800)
})

test('above-target principal retains the actual completion rate',()=>{
  const row=F.goals(loans,{monthFloor:500,monthGoal:800},today)[0]
  assert.equal(row.percent,125)
  assert.equal(row.left,0)
})
