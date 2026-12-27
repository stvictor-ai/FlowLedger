(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory()
  else root.ToujiFinance = factory()
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'
  const cents = value => Math.round(Number(value || 0) * 100)
  function timeline(loans) {
    return loans.filter(l=>!l.closed).map(l=>{
      // An interest-only instalment can share the final principal date.
      const due = l.events.filter(e=>e.date===l.maturityDate&&!e.paid)
        .reduce((sum,e)=>sum+cents(e.amount),0) || cents(l.remaining)
      const reserve = Math.max(0,cents(l.reserve))
      return {...l, due:due/100, reserve:reserve/100, gap:Math.max(0,due-reserve)/100,
        percent:l.principal?Math.min(100,l.repaidPrincipal*100/l.principal):0}
    }).sort((a,b)=>(a.maturityDate||'9999').localeCompare(b.maturityDate||'9999')||b.due-a.due)
  }
  function progress(label,paid,goal,floor=0) {
    return {label,paid,goal,floor,percent:goal?100*paid/goal:0,
      left:Math.max(0,cents(goal)-cents(paid))/100,minimum:Math.max(0,cents(floor)-cents(paid))/100}
  }
  function targets(plan,yearly) {
    const n=yearly?12:1
    const floor=plan.monthFloor*n
    return {floor,goal:Math.max(floor,plan.monthGoal*n)}
  }
  function paidIn(loans,start,end) {
    let principal=0,interest=0
    for(const loan of loans)for(const row of loan.repayments){
      if(row.date>=start&&row.date<=end){
        principal+=cents(row.principal)
        interest+=cents(row.interest)
      }
    }
    return {paid:principal/100,interest:interest/100}
  }
  function goals(loans,plan,today) {
    const bars=[false,true].map(yearly=>{
      const start=yearly?today.slice(0,4)+'-01-01':today.slice(0,7)+'-01'
      const {floor,goal}=targets(plan,yearly)
      return progress(yearly?'今年':'本月',paidIn(loans,start,today).paid,goal,floor)
    })
    const principal=loans.reduce((s,l)=>s+cents(l.principal),0)/100
    bars.push(progress('累计',paidIn(loans,'',today).paid,principal))
    return bars
  }
  function period(today,key){
    const annual=key.length===4
    const start=key+(annual?'-01-01':'-01')
    const prev=new Date(Date.parse(start+'T00:00:00Z')-86400000).toISOString().slice(0,10)
    const date=new Date(start+'T00:00:00Z')
    date.setUTCMonth(date.getUTCMonth()+(annual?12:1),0)
    const end=date.toISOString().slice(0,10)
    return {start,end:today<end?today:end,prev,annual}
  }
  function report({key,today,history,entries,amountCNY,loans,plan,includeDebt}){
    const {start,end,prev,annual}=period(today,key)
    const dates=history.filter(p=>p.day>=start&&p.day<=end)
    const last=dates.at(-1)
    const prior=history.find(p=>p.day===prev)
    const base=prior||dates[0]
    const comparable=!!(last&&base&&last.day>base.day)
    let invested=0,withdrawn=0,windowNet=0
    for(const e of entries){
      const d=(e.date||'').slice(0,10)
      if(d<start||d>end||(e.type!=='入金'&&e.type!=='出金'))continue
      const amount=cents(amountCNY(e))
      if(e.type==='入金')invested+=amount
      else withdrawn+=amount
      if(comparable&&d>base.day&&d<=last.day)windowNet+=e.type==='入金'?amount:-amount
    }
    const assets=comparable?cents(last.assets)-cents(base.assets):null
    const reduction=comparable&&includeDebt?cents(base.principal)-cents(last.principal):null
    const {paid,interest}=paidIn(includeDebt?loans:[],start,end)
    const {goal,floor}=targets(plan,annual)
    return {start,end,annual,count:dates.length,asOf:last?.day,from:comparable?base.day:null,
      partial:comparable&&(!prior||last.day!==end),estimated:!!(last?.estimated||(comparable&&base.estimated)),
      closing:last?(cents(last.assets)-(includeDebt?cents(last.principal):0))/100:null,
      assets:comparable?assets/100:null,reduction:reduction===null?null:reduction/100,
      change:comparable?(assets+(reduction||0))/100:null,profit:comparable?(assets-windowNet)/100:null,
      invested:invested/100,withdrawn:withdrawn/100,net:(invested-withdrawn)/100,
      paid,interest,target:progress(annual?'年度':'月度',paid,goal,floor)}
  }
  return {timeline,goals,report}
})
